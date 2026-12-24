#!/usr/bin/env python3
"""
Fetch all original-resolution architectural reference images for the
FPT F-Ville 3 Campus (TTT Architects) project from KienViet.

Supports:
- Inspecting HTML <img> tags (src, data-src, data-original, srcset)
- Parsing embedded <script id="__NEXT_DATA__"> / <script id="__NUXT_DATA__">
- Querying KienViet's SPA backend API (https://api.kienviet.net/api/v1/post/show/<slug>)
  including both inline article content images and the full gallery
  ("Xem đầy đủ hình ảnh trong bài tại đây")
- Filtering out ads, site logos, banners, and related/recommended articles
- Resolving highest-resolution original URLs (stripping thumbnail/resize suffixes)
- Content-hash deduplication and sequential naming (01-..., 02-...)
"""

from __future__ import annotations

import argparse
import concurrent.futures
import hashlib
import html as html_lib
import json
import os
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from html.parser import HTMLParser
from pathlib import Path
from typing import Any

DEFAULT_ARTICLE_URL = (
    "https://kienviet.net/2025/9/22/"
    "fpt-f-ville-3-campus-khi-noi-that-ke-chuyen-tu-lang-lon-len-ttt-architects"
)
KIENVIET_API_BASE = "https://api.kienviet.net/api/v1/post/show/"

USER_AGENT = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/131.0.0.0 Safari/537.36"
)

EXCLUDE_URL_SUBSTRINGS = (
    "logo-kienviet",
    "/logo",
    "banner",
    "quang-cao",
    "/ads/",
    "doubleclick",
    "googlesyndication",
    "googletagmanager",
    "facebook.com",
    "avatar",
    "favicon",
    "icon-",
    "placeholder",
)

ALLOWED_IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp"}


@dataclass
class CandidateImage:
    url: str
    source_section: str  # "content", "gallery", "thumbnail", "html", "next_data"
    caption: str = ""
    original_name: str = ""


class ArticleImgParser(HTMLParser):
    """Extract <img> sources (src, data-src, data-original, srcset) from HTML."""

    def __init__(self) -> None:
        super().__init__()
        self.images: list[tuple[str, str]] = []  # (url, alt)

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag.lower() != "img":
            return
        attr_map = {k.lower(): (v or "").strip() for k, v in attrs}
        alt = attr_map.get("alt", "")

        best_url = ""
        srcset = attr_map.get("srcset") or attr_map.get("data-srcset") or ""
        if srcset:
            best_url = pick_largest_from_srcset(srcset)

        if not best_url:
            for key in ("data-original", "data-full-url", "data-src", "src"):
                if attr_map.get(key):
                    best_url = attr_map[key]
                    break

        if best_url and not best_url.startswith("data:"):
            self.images.append((best_url, alt))


def pick_largest_from_srcset(srcset: str) -> str:
    """Pick the highest-width or highest-density URL from a srcset string."""
    best_url = ""
    best_score = -1.0
    for part in srcset.split(","):
        tokens = part.strip().split()
        if not tokens:
            continue
        url = tokens[0]
        score = 1.0
        if len(tokens) > 1:
            desc = tokens[1].lower()
            if desc.endswith("w"):
                try:
                    score = float(desc[:-1])
                except ValueError:
                    pass
            elif desc.endswith("x"):
                try:
                    score = float(desc[:-1]) * 1000.0
                except ValueError:
                    pass
        if score > best_score:
            best_score = score
            best_url = url
    return best_url


def http_get(url: str, referer: str = "https://kienviet.net/", timeout: int = 30) -> tuple[bytes, dict[str, str]]:
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": USER_AGENT,
            "Accept": "*/*",
            "Referer": referer,
        },
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        data = resp.read()
        headers = {k.lower(): v for k, v in resp.headers.items()}
        return data, headers


def is_excluded_url(url: str) -> bool:
    low = url.lower()
    if any(tok in low for tok in EXCLUDE_URL_SUBSTRINGS):
        return True
    parsed = urllib.parse.urlparse(low)
    ext = Path(parsed.path).suffix
    if ext and ext not in ALLOWED_IMAGE_EXTS:
        return True
    return False


def strip_resize_suffix(url: str) -> str:
    """Strip common WordPress/CDN resize suffixes (e.g., -1024x768.jpg or ?w=800)."""
    parsed = urllib.parse.urlsplit(url)
    # Remove resize query parameters
    qs = urllib.parse.parse_qsl(parsed.query, keep_blank_values=True)
    filtered_qs = [
        (k, v)
        for k, v in qs
        if k.lower() not in {"w", "h", "width", "height", "resize", "fit", "quality", "q"}
    ]
    new_path = re.sub(
        r"-\d{2,4}x\d{2,4}(?=\.(?:jpe?g|png|webp)$)",
        "",
        parsed.path,
        flags=re.IGNORECASE,
    )
    new_path = re.sub(
        r"-(?:thumb|thumbnail|small|medium|scaled)(?=\.(?:jpe?g|png|webp)$)",
        "",
        new_path,
        flags=re.IGNORECASE,
    )
    return urllib.parse.urlunsplit(
        (parsed.scheme, parsed.netloc, new_path, urllib.parse.urlencode(filtered_qs), "")
    )


def extract_images_from_html_fragment(fragment: str, base_url: str, section: str) -> list[CandidateImage]:
    if not fragment:
        return []
    parser = ArticleImgParser()
    parser.feed(fragment)
    results: list[CandidateImage] = []

    # Also attempt to grab figcaption or italic caption text following each img
    img_blocks = re.findall(
        r"<img[^>]+>(?:\s*</[^>]+>)*\s*(?:<(?:figcaption|em|p)[^>]*>(.*?)</(?:figcaption|em|p)>)?",
        fragment,
        flags=re.IGNORECASE | re.DOTALL,
    )
    captions = [
        re.sub(r"\s+", " ", html_lib.unescape(re.sub(r"<[^>]+>", "", cap or ""))).strip()
        for cap in img_blocks
    ]

    for idx, (raw_url, alt) in enumerate(parser.images):
        abs_url = urllib.parse.urljoin(base_url, raw_url)
        if is_excluded_url(abs_url):
            continue
        cap = alt or (captions[idx] if idx < len(captions) else "")
        results.append(CandidateImage(url=abs_url, source_section=section, caption=cap))
    return results


def parse_image_dimensions(data: bytes) -> tuple[int, int, str]:
    """Pure-Python parser for JPEG, PNG, and WebP dimensions."""
    # PNG
    if data[:8] == b"\x89PNG\r\n\x1a\n" and len(data) >= 24:
        w, h = struct.unpack(">II", data[16:24])
        return w, h, ".png"

    # WebP
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP" and len(data) >= 30:
        chunk = data[12:16]
        if chunk == b"VP8X" and len(data) >= 30:
            w = 1 + int.from_bytes(data[24:27], "little")
            h = 1 + int.from_bytes(data[27:30], "little")
            return w, h, ".webp"
        if chunk == b"VP8 " and len(data) >= 30:
            w = struct.unpack("<H", data[26:28])[0] & 0x3FFF
            h = struct.unpack("<H", data[28:30])[0] & 0x3FFF
            return w, h, ".webp"
        if chunk == b"VP8L" and len(data) >= 25:
            bits = struct.unpack("<I", data[21:25])[0]
            w = (bits & 0x3FFF) + 1
            h = ((bits >> 14) & 0x3FFF) + 1
            return w, h, ".webp"

    # JPEG
    if data[:2] == b"\xff\xd8":
        i = 2
        n = len(data)
        while i + 9 < n:
            if data[i] != 0xFF:
                i += 1
                continue
            while i < n and data[i] == 0xFF:
                i += 1
            if i >= n:
                break
            marker = data[i]
            i += 1
            if marker in (0xD8, 0xD9, 0x01) or (0xD0 <= marker <= 0xD7):
                continue
            if i + 2 > n:
                break
            seg_len = struct.unpack(">H", data[i : i + 2])[0]
            if marker in (
                0xC0, 0xC1, 0xC2, 0xC3,
                0xC5, 0xC6, 0xC7,
                0xC9, 0xCA, 0xCB,
                0xCD, 0xCE, 0xCF,
            ):
                if i + 7 <= n:
                    h, w = struct.unpack(">HH", data[i + 3 : i + 7])
                    return w, h, ".jpg"
            i += seg_len

    return 0, 0, ""


def extract_slug_from_url(article_url: str) -> str:
    path = urllib.parse.urlparse(article_url).path.strip("/")
    parts = [p for p in path.split("/") if p and p != "gallery"]
    return parts[-1] if parts else ""


def collect_candidates(article_url: str) -> tuple[dict[str, Any], list[CandidateImage]]:
    candidates: list[CandidateImage] = []
    meta: dict[str, Any] = {"article_url": article_url}

    # 1. Fetch article page HTML (inspect <img>, __NEXT_DATA__, __NUXT_DATA__)
    try:
        html_bytes, _ = http_get(article_url)
        html_text = html_bytes.decode("utf-8", errors="replace")
        meta["html_bytes"] = len(html_bytes)

        next_match = re.search(
            r'<script[^>]*id=["\']__NEXT_DATA__["\'][^>]*>(.*?)</script>',
            html_text,
            flags=re.DOTALL | re.IGNORECASE,
        )
        if next_match:
            try:
                next_data = json.loads(next_match.group(1))
                meta["has_next_data"] = True
                # Extract any image URLs inside pageProps only
                page_props_str = json.dumps(next_data.get("props", {}).get("pageProps", {}))
                for u in re.findall(r"https?://[^\"'\\s]+\.(?:jpe?g|png|webp)", page_props_str, flags=re.I):
                    if not is_excluded_url(u):
                        candidates.append(CandidateImage(url=u, source_section="next_data"))
            except json.JSONDecodeError:
                pass

        # Inspect inline HTML images if server-rendered
        for cand in extract_images_from_html_fragment(html_text, article_url, "html"):
            candidates.append(cand)
    except Exception as exc:
        print(f"[warn] Could not fetch HTML page directly: {exc}", file=sys.stderr)

    # 2. Fetch KienViet API JSON (Nuxt SPA data source for article content + full gallery)
    slug = extract_slug_from_url(article_url)
    if "kienviet.net" in article_url and slug:
        api_url = KIENVIET_API_BASE + urllib.parse.quote(slug)
        meta["api_url"] = api_url
        api_bytes, _ = http_get(api_url, referer=article_url)
        payload = json.loads(api_bytes.decode("utf-8"))
        post = payload.get("data", {}).get("post", {})
        if not post:
            raise RuntimeError(f"Unexpected API response from {api_url}: missing data.post")

        meta["post_id"] = post.get("id")
        meta["title"] = post.get("title")
        meta["published_at"] = post.get("published_at")
        meta["information"] = post.get("information", [])

        # 2a. Cover thumbnail first (often full 1920px hero image)
        thumb_url = (post.get("storage_thumbnail_url") or "").strip()
        if thumb_url and not is_excluded_url(thumb_url):
            candidates.append(
                CandidateImage(
                    url=thumb_url,
                    source_section="thumbnail",
                    caption="Article cover hero image",
                )
            )

        # 2b. Inline content images (content.short + content.content — often full 1920px)
        content_obj = post.get("content") or {}
        if isinstance(content_obj, dict):
            for subkey in ("short", "content"):
                frag = content_obj.get(subkey) or ""
                candidates.extend(
                    extract_images_from_html_fragment(frag, article_url, f"content.{subkey}")
                )
        elif isinstance(content_obj, str):
            candidates.extend(extract_images_from_html_fragment(content_obj, article_url, "content"))

        # 2c. Full article gallery ("Xem đầy đủ hình ảnh trong bài tại đây")
        # Intentionally skips post["relateds"], post["view_more"], post["category"]["posts"]
        for item in post.get("images") or []:
            file_obj = item.get("file") if isinstance(item, dict) else None
            if not isinstance(file_obj, dict):
                continue
            url = (
                file_obj.get("storage_url")
                or file_obj.get("storage_large_url")
                or file_obj.get("storage_thumbnail_url")
                or ""
            ).strip()
            if not url or is_excluded_url(url):
                continue
            candidates.append(
                CandidateImage(
                    url=url,
                    source_section="gallery",
                    caption=(file_obj.get("alt") or "").strip(),
                    original_name=(file_obj.get("original_name") or file_obj.get("name") or "").strip(),
                )
            )

    # Deduplicate by exact URL preserving order
    seen_urls: set[str] = set()
    unique_candidates: list[CandidateImage] = []
    for c in candidates:
        if c.url not in seen_urls:
            seen_urls.add(c.url)
            unique_candidates.append(c)
    return meta, unique_candidates


def download_candidate(cand: CandidateImage, referer: str) -> dict[str, Any]:
    """Download highest-resolution version of a candidate image."""
    stripped = strip_resize_suffix(cand.url)
    urls_to_try = [stripped, cand.url] if stripped != cand.url else [cand.url]

    last_err: Exception | None = None
    for attempt_url in urls_to_try:
        for _retry in range(3):
            try:
                data, headers = http_get(attempt_url, referer=referer, timeout=45)
                w, h, detected_ext = parse_image_dimensions(data)
                if w == 0 or h == 0:
                    raise ValueError(
                        f"Downloaded payload from {attempt_url} is not a recognized image "
                        f"(content-type={headers.get('content-type')}, bytes={len(data)})"
                    )
                return {
                    "candidate": cand,
                    "resolved_url": attempt_url,
                    "data": data,
                    "width": w,
                    "height": h,
                    "ext": detected_ext,
                    "sha256": hashlib.sha256(data).hexdigest(),
                }
            except Exception as exc:
                last_err = exc
    raise RuntimeError(f"Failed downloading {cand.url}: {last_err}")


def compute_visual_signature(data: bytes, ext: str) -> tuple[int, bytes] | None:
    """Compute a 128-bit dHash and 96x36 RGB thumbnail via macOS sips (if available)."""
    if not shutil.which("sips"):
        return None
    src_path = ""
    bmp_path = ""
    try:
        with tempfile.NamedTemporaryFile(suffix=ext or ".jpg", delete=False) as tf_in:
            tf_in.write(data)
            src_path = tf_in.name
        with tempfile.NamedTemporaryFile(suffix=".bmp", delete=False) as tf_out:
            bmp_path = tf_out.name

        subprocess.run(
            ["sips", "-z", "36", "96", "-s", "format", "bmp", src_path, "--out", bmp_path],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            check=True,
        )
        b = Path(bmp_path).read_bytes()
        offset = int.from_bytes(b[10:14], "little")
        w = abs(int.from_bytes(b[18:22], "little", signed=True))
        h = abs(int.from_bytes(b[22:26], "little", signed=True))
        bpp = int.from_bytes(b[28:30], "little") // 8
        row_stride = ((w * bpp + 3) // 4) * 4

        rgb = bytearray()
        for y in range(h):
            base = offset + y * row_stride
            for x in range(w):
                p = base + x * bpp
                rgb.extend((b[p], b[p + 1], b[p + 2]))

        # Downsample 96x36 -> 17x8 grayscale grid for 128-bit dHash
        bits = 0
        for gy in range(8):
            sy = int((gy + 0.5) * h / 8)
            row_vals: list[float] = []
            for gx in range(17):
                sx = int((gx + 0.5) * w / 17)
                idx = (sy * w + sx) * 3
                blue, green, red = rgb[idx], rgb[idx + 1], rgb[idx + 2]
                row_vals.append(0.299 * red + 0.587 * green + 0.114 * blue)
            for gx in range(16):
                bits = (bits << 1) | (1 if row_vals[gx] > row_vals[gx + 1] else 0)
        return bits, bytes(rgb)
    except Exception:
        return None
    finally:
        for p in (src_path, bmp_path):
            if p and os.path.exists(p):
                os.unlink(p)


def is_visual_duplicate(a: dict[str, Any], b: dict[str, Any]) -> bool:
    """Return True if two images have matching aspect ratio and near-identical visual content."""
    if a["sha256"] == b["sha256"]:
        return True
    ar_a = a["width"] / max(a["height"], 1)
    ar_b = b["width"] / max(b["height"], 1)
    if abs(ar_a - ar_b) / max(ar_a, ar_b) > 0.025:
        return False
    sig_a = a.get("visual_sig")
    sig_b = b.get("visual_sig")
    if not sig_a or not sig_b:
        return False
    dhash_a, rgb_a = sig_a
    dhash_b, rgb_b = sig_b
    hamming = (dhash_a ^ dhash_b).bit_count()
    if len(rgb_a) == len(rgb_b) and rgb_a:
        mae = sum(abs(x - y) for x, y in zip(rgb_a, rgb_b)) / len(rgb_a)
        if mae < 6.5:
            return True
        if mae < 10.0 and hamming <= 8:
            return True
    return False


def quality_rank(item: dict[str, Any]) -> tuple[int, int]:
    """Higher pixel count first, then larger byte size (higher JPEG quality)."""
    return (item["width"] * item["height"], len(item["data"]))


def build_descriptive_filename(index: int, resolved_url: str, ext: str, original_name: str = "") -> str:
    """Build sequential filename `01-<descriptive-stem>.<ext>` preserving URL filename."""
    url_name = Path(urllib.parse.urlparse(resolved_url).path).name
    stem = Path(url_name).stem if url_name else Path(original_name).stem
    # Sanitize while keeping descriptive words and numbers intact
    stem = re.sub(r"[^A-Za-z0-9._-]+", "-", stem).strip("-")
    if not stem:
        stem = "image"
    return f"{index:02d}-{stem}{ext}"


def main() -> int:
    parser = argparse.ArgumentParser(description="Fetch F-Ville 3 reference images from KienViet.")
    parser.add_argument("--url", default=DEFAULT_ARTICLE_URL, help="Source KienViet article URL")
    parser.add_argument(
        "--out",
        default=str(Path(__file__).resolve().parent / "references"),
        help="Output directory for downloaded images",
    )
    parser.add_argument("--workers", type=int, default=8, help="Parallel download threads")
    parser.add_argument(
        "--clean",
        action="store_true",
        help="Remove existing image files in output directory before saving",
    )
    args = parser.parse_args()

    out_dir = Path(args.out).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    print(f"[fetch] Article URL: {args.url}")
    meta, candidates = collect_candidates(args.url)
    print(f"[fetch] Discovered {len(candidates)} candidate image URLs from article & gallery.")

    if not candidates:
        print("[error] No images discovered.", file=sys.stderr)
        return 1

    # Download concurrently while preserving discovery order
    results: list[dict[str, Any] | None] = [None] * len(candidates)
    errors: list[tuple[int, str, str]] = []

    with concurrent.futures.ThreadPoolExecutor(max_workers=args.workers) as pool:
        future_map = {
            pool.submit(download_candidate, cand, args.url): idx
            for idx, cand in enumerate(candidates)
        }
        for fut in concurrent.futures.as_completed(future_map):
            idx = future_map[fut]
            try:
                results[idx] = fut.result()
            except Exception as exc:
                errors.append((idx, candidates[idx].url, str(exc)))

    if errors:
        for idx, u, msg in errors:
            print(f"[warn] Failed #{idx + 1} ({u}): {msg}", file=sys.stderr)

    # Compute visual signatures for resolution-aware deduplication
    downloaded = [r for r in results if r is not None]
    for res in downloaded:
        res["visual_sig"] = compute_visual_signature(res["data"], res["ext"])

    # Deduplicate exact & visual duplicates, always keeping the highest-resolution / highest-quality copy
    unique_items: list[dict[str, Any]] = []
    duplicates: list[dict[str, Any]] = []

    for res in downloaded:
        matched_idx: int | None = None
        for u_idx, existing in enumerate(unique_items):
            if is_visual_duplicate(existing, res):
                matched_idx = u_idx
                break

        if matched_idx is None:
            unique_items.append(res)
            continue

        existing = unique_items[matched_idx]
        if quality_rank(res) > quality_rank(existing):
            # Upgrade stored item to higher-resolution / higher-quality version
            if existing["candidate"].caption and not res["candidate"].caption:
                res["candidate"].caption = existing["candidate"].caption
            duplicates.append(
                {
                    "dropped_url": existing["resolved_url"],
                    "dropped_dims": f"{existing['width']}x{existing['height']}",
                    "kept_url": res["resolved_url"],
                    "kept_dims": f"{res['width']}x{res['height']}",
                    "reason": "lower_resolution_or_quality_duplicate",
                }
            )
            unique_items[matched_idx] = res
        else:
            if res["candidate"].caption and not existing["candidate"].caption:
                existing["candidate"].caption = res["candidate"].caption
            duplicates.append(
                {
                    "dropped_url": res["resolved_url"],
                    "dropped_dims": f"{res['width']}x{res['height']}",
                    "kept_url": existing["resolved_url"],
                    "kept_dims": f"{existing['width']}x{existing['height']}",
                    "reason": "lower_resolution_or_quality_duplicate",
                }
            )

    if args.clean:
        for p in out_dir.iterdir():
            if p.is_file() and p.suffix.lower() in ALLOWED_IMAGE_EXTS:
                p.unlink()

    saved_records: list[dict[str, Any]] = []
    total_bytes = 0
    for idx, item in enumerate(unique_items, 1):
        cand: CandidateImage = item["candidate"]
        filename = build_descriptive_filename(
            idx, item["resolved_url"], item["ext"], cand.original_name
        )
        dest = out_dir / filename
        dest.write_bytes(item["data"])
        size_bytes = len(item["data"])
        total_bytes += size_bytes

        saved_records.append(
            {
                "index": idx,
                "filename": filename,
                "source_url": item["resolved_url"],
                "source_section": cand.source_section,
                "original_name": cand.original_name,
                "caption": cand.caption,
                "width": item["width"],
                "height": item["height"],
                "bytes": size_bytes,
                "sha256": item["sha256"],
            }
        )

    # Merge with existing manifest.json if present (preserving analyzed fields)
    manifest_path = out_dir / "manifest.json"
    existing_by_url: dict[str, dict[str, Any]] = {}
    existing_summary: dict[str, Any] | None = None
    if manifest_path.exists():
        try:
            prev = json.loads(manifest_path.read_text(encoding="utf-8"))
            existing_summary = prev.get("summary")
            for item in prev.get("images", []):
                if item.get("source_url"):
                    existing_by_url[item["source_url"]] = item
        except Exception:
            pass

    for rec in saved_records:
        prev_item = existing_by_url.get(rec["source_url"], {})
        rec["board_title"] = prev_item.get("board_title", "")
        rec["category"] = prev_item.get("category", "uncategorized")
        rec["zones_covered"] = prev_item.get("zones_covered", [])
        rec["materials"] = prev_item.get("materials", [])
        rec["dimensions_and_metrics"] = prev_item.get("dimensions_and_metrics", "")
        rec["architectural_notes"] = prev_item.get("architectural_notes", "")

    manifest_obj: dict[str, Any] = {
        "project": "FPT F-Ville 3 Campus (TTT Architects — Giải Bạc Giải thưởng KTQG 2024–2025)",
        "source_article": meta,
        "stats": {
            "candidates_discovered": len(candidates),
            "downloaded_unique": len(saved_records),
            "duplicates_skipped": len(duplicates),
            "download_errors": len(errors),
            "total_bytes": total_bytes,
        },
        "duplicates": duplicates,
        "images": saved_records,
    }
    if existing_summary is not None:
        manifest_obj["summary"] = existing_summary

    manifest_path.write_text(
        json.dumps(manifest_obj, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )

    print(
        f"[done] Saved {len(saved_records)} unique images "
        f"({total_bytes / (1024 * 1024):.2f} MB) to {out_dir}"
    )
    print(f"[done] Skipped {len(duplicates)} duplicate(s), {len(errors)} error(s).")
    return 0 if saved_records and not errors else 1


if __name__ == "__main__":
    raise SystemExit(main())
