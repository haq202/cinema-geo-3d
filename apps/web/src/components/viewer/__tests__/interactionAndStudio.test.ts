import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import * as THREE from "three";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import StudioPage from "@/app/studio/page";
import { CanvasContainer } from "@/components/viewer/CanvasContainer";
import { GameHUD } from "@/components/viewer/GameHUD";
import type { SceneManager, SceneManagerOptions } from "@/engine/SceneManager";
import type { LocationDto, PaginatedResponse, SceneDto } from "@/lib/types";
import { useViewerStore } from "@/store/viewerStore";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean; React?: typeof React }).IS_REACT_ACT_ENVIRONMENT =
  true;
(globalThis as { React?: typeof React }).React = React;

interface MockSceneManagerRecord {
  instance: SceneManager;
  options: SceneManagerOptions;
  mocks: {
    loadScene: ReturnType<typeof vi.fn>;
    resize: ReturnType<typeof vi.fn>;
    frameCameraToBox3: ReturnType<typeof vi.fn>;
    getCurrentAsset: ReturnType<typeof vi.fn>;
    teleportTo: ReturnType<typeof vi.fn>;
    exitPointerLock: ReturnType<typeof vi.fn>;
    setCameraMode: ReturnType<typeof vi.fn>;
    dispose: ReturnType<typeof vi.fn>;
  };
}

function createMockSceneManager(options: SceneManagerOptions): MockSceneManagerRecord {
  let disposed = false;
  const loadScene = vi.fn().mockResolvedValue(null);
  const resize = vi.fn();
  const frameCameraToBox3 = vi.fn();
  const getCurrentAsset = vi.fn(() => null);
  const teleportTo = vi.fn();
  const exitPointerLock = vi.fn();
  const setCameraMode = vi.fn();
  const dispose = vi.fn(() => {
    disposed = true;
  });

  const instance = {
    get isDisposed() {
      return disposed;
    },
    loadScene,
    resize,
    frameCameraToBox3,
    getCurrentAsset,
    teleportTo,
    exitPointerLock,
    setCameraMode,
    dispose,
  } as unknown as SceneManager;

  return {
    instance,
    options,
    mocks: {
      loadScene,
      resize,
      frameCameraToBox3,
      getCurrentAsset,
      teleportTo,
      exitPointerLock,
      setCameraMode,
      dispose,
    },
  };
}

function makeScene(overrides: Partial<SceneDto> = {}): SceneDto {
  return {
    id: "scene-001",
    location_id: "loc-001",
    title: "Main Courtyard",
    asset_object_key: "public/scenes/courtyard.glb",
    asset_url: "/storage/cinema-assets/public/scenes/courtyard.glb",
    asset_size_bytes: 2048,
    triangle_count: 500,
    bounding_box: null,
    scene_config: null,
    is_published: true,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

function makeLocation(overrides: Partial<LocationDto> = {}): LocationDto {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    slug: "shibuya-crossing",
    name: "Shibuya Crossing",
    description: "Iconic scramble crossing.",
    film_title: "Lost in Translation",
    country_code: "JP",
    location: { lat: 35.6595, lon: 139.7004 },
    thumbnail_url: "/storage/cinema-assets/public/thumbs/shibuya.jpg",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

function makeValidGlbBytes(payloadSize = 8): Uint8Array {
  const totalLength = 12 + payloadSize;
  const buffer = new ArrayBuffer(totalLength);
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  bytes[0] = 0x67;
  bytes[1] = 0x6c;
  bytes[2] = 0x54;
  bytes[3] = 0x46;
  view.setUint32(4, 2, true);
  view.setUint32(8, totalLength, true);
  return bytes;
}

function makeFileFromBytes(
  bytes: Uint8Array,
  name: string,
  type = "model/gltf-binary",
): File {
  const copy = Uint8Array.from(bytes);
  const file = new File([copy], name, { type });
  if (typeof file.arrayBuffer !== "function") {
    Object.defineProperty(file, "arrayBuffer", {
      value: async () => copy.buffer.slice(0),
    });
  }
  return file;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function setInputValue(
  element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
  value: string,
): void {
  const proto =
    element instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : element instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(proto, "value");
  descriptor?.set?.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
  element.dispatchEvent(new Event("change", { bubbles: true }));
}

function setFileInputFiles(input: HTMLInputElement, files: File[]): void {
  const fileList = {
    length: files.length,
    item: (index: number) => files[index] ?? null,
    ...Object.fromEntries(files.map((file, index) => [index, file])),
  } as unknown as FileList;

  Object.defineProperty(input, "files", {
    value: fileList,
    configurable: true,
  });
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

async function flushMicrotasks(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("GameHUD & CanvasContainer interaction + Studio direct .glb upload", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    useViewerStore.getState().reset();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    vi.restoreAllMocks();
  });

  it("shows [E] prompt on nearby INTERACT_* node, opens panel on E (exiting Pointer Lock), teleports on click, and closes on Esc", async () => {
    let record: MockSceneManagerRecord | null = null;
    const scene = makeScene();

    await act(async () => {
      root.render(
        React.createElement(
          React.Fragment,
          null,
          React.createElement(CanvasContainer, {
            scene,
            createSceneManager: (opts) => {
              record = createMockSceneManager(opts);
              return record.instance;
            },
          }),
          React.createElement(GameHUD, {
            locationName: "Shibuya Crossing",
            scenes: [scene],
            activeSceneId: scene.id,
            onSelectScene: vi.fn(),
          }),
        ),
      );
    });

    expect(record).not.toBeNull();
    const mgr = record!;

    // Emit parsed INTERACT_* points + pointer lock + camera mode from SceneManager
    const ptAObj = new THREE.Object3D();
    const ptBObj = new THREE.Object3D();
    await act(async () => {
      mgr.options.onSceneNodesParsed?.({
        spawnPoint: {
          found: false,
          nodeName: null,
          position: new THREE.Vector3(0, 1.75, 0),
          quaternion: new THREE.Quaternion(),
          yaw: 0,
          object: null,
        },
        colliderMeshes: [],
        hasExplicitColliders: false,
        interactPoints: [
          {
            id: "interact-alpha",
            nodeName: "INTERACT_AlphaGate",
            label: "Alpha Gate",
            position: [1.5, 0, 2.5],
            worldPosition: new THREE.Vector3(1.5, 0, 2.5),
            object: ptAObj,
          },
          {
            id: "interact-beta",
            nodeName: "INTERACT_BetaRooftop",
            label: "Beta Rooftop",
            position: [12, 4.5, -8],
            worldPosition: new THREE.Vector3(12, 4.5, -8),
            object: ptBObj,
          },
        ],
      });
      mgr.options.onPointerLockChange?.(true);
      mgr.options.onCameraModeChange?.("third-person");
    });

    expect(
      container.querySelector('[data-testid="game-hud-pointer-lock-hint"]')?.textContent,
    ).toContain("Mouse Locked");
    expect(
      container.querySelector('[data-testid="game-hud-camera-mode"]')?.textContent,
    ).toContain("3P");
    expect(container.querySelector('[data-testid="game-hud-interact-prompt"]')).toBeNull();

    // Player approaches INTERACT_AlphaGate (< 2.5m)
    await act(async () => {
      mgr.options.onNearbyInteractChange?.("interact-alpha");
    });

    const promptEl = container.querySelector('[data-testid="game-hud-interact-prompt"]');
    expect(promptEl).not.toBeNull();
    expect(promptEl?.textContent).toContain("Nhấn [E] để tương tác");
    expect(promptEl?.textContent).toContain("Alpha Gate");

    // Press E to open interaction panel -> triggers exitPointerLock()
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "e", bubbles: true }));
    });

    expect(mgr.mocks.exitPointerLock).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[data-testid="game-hud-interact-prompt"]')).toBeNull();

    const panel = container.querySelector('[data-testid="game-hud-interact-panel"]');
    expect(panel).not.toBeNull();
    expect(
      container.querySelector('[data-testid="interact-panel-title"]')?.textContent,
    ).toBe("Alpha Gate");
    expect(
      container.querySelector('[data-testid="interact-panel-coords"]')?.textContent,
    ).toContain("1.50, 0.00, 2.50");

    // Click fast-travel button for Beta Rooftop -> calls SceneManager.teleportTo and closes panel
    const betaBtn = container.querySelector(
      '[data-testid="fast-travel-btn-interact-beta"]',
    ) as HTMLButtonElement | null;
    expect(betaBtn).not.toBeNull();

    await act(async () => {
      betaBtn?.click();
    });

    expect(mgr.mocks.teleportTo).toHaveBeenCalledWith([12, 4.5, -8]);
    expect(container.querySelector('[data-testid="game-hud-interact-panel"]')).toBeNull();

    // Re-open with E, then dismiss cleanly with Escape
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "E", bubbles: true }));
    });
    expect(container.querySelector('[data-testid="game-hud-interact-panel"]')).not.toBeNull();

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(container.querySelector('[data-testid="game-hud-interact-panel"]')).toBeNull();
  });

  it("rejects non-.glb extensions and invalid magic bytes in /studio, uploads valid .glb to /api/v1/locations/{slug}/scenes, and links to /locations/<slug>", async () => {
    const locationsPayload: PaginatedResponse<LocationDto> = {
      items: [makeLocation()],
      total: 1,
      limit: 100,
      offset: 0,
    };
    const uploadedScene = makeScene({ title: "Walkable Rooftop" });

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url.startsWith("/api/v1/locations?") && method === "GET") {
        return jsonResponse(locationsPayload, 200);
      }
      if (url === "/api/v1/locations/shibuya-crossing/scenes" && method === "POST") {
        return jsonResponse(uploadedScene, 201);
      }
      if (url.startsWith("/api/v1/jobs") && method === "GET") {
        return jsonResponse({ items: [], total: 0, limit: 25, offset: 0 }, 200);
      }
      return jsonResponse({ error: "unexpected" }, 500);
    });
    vi.stubGlobal("fetch", fetchMock);

    await act(async () => {
      root.render(React.createElement(StudioPage));
    });
    await flushMicrotasks();

    // Helper guidance for walkable node naming is surfaced
    const guide = container.querySelector('[data-testid="scene-walkable-node-guide"]');
    expect(guide).not.toBeNull();
    expect(guide?.textContent).toContain("SPAWN_POINT");
    expect(guide?.textContent).toContain("COLLIDER_*");
    expect(guide?.textContent).toContain("INTERACT_*");

    const titleInput = container.querySelector(
      '[data-testid="scene-title-input"]',
    ) as HTMLInputElement;
    const fileInput = container.querySelector(
      '[data-testid="scene-file-input"]',
    ) as HTMLInputElement;
    const form = container.querySelector(
      '[data-testid="upload-scene-form"]',
    ) as HTMLFormElement;

    await act(async () => {
      setInputValue(titleInput, "Walkable Rooftop");
    });

    // 1. Reject non-.glb extension even if payload has valid GLB magic bytes
    await act(async () => {
      setFileInputFiles(fileInput, [
        makeFileFromBytes(makeValidGlbBytes(8), "scene.gltf", "model/gltf+json"),
      ]);
    });
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await flushMicrotasks();

    expect(
      container.querySelector('[data-testid="scene-form-error"]')?.textContent,
    ).toContain(".glb extension");

    // 2. Reject invalid magic bytes
    await act(async () => {
      setFileInputFiles(fileInput, [
        makeFileFromBytes(new Uint8Array([0x00, 0x01, 0x02, 0x03, 2, 0, 0, 0, 12, 0, 0, 0]), "bad.glb"),
      ]);
    });
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await flushMicrotasks();

    expect(
      container.querySelector('[data-testid="scene-form-error"]')?.textContent,
    ).toContain("Invalid GLB magic");

    const postCallsBeforeValid = fetchMock.mock.calls.filter(
      ([u, init]) =>
        typeof u === "string" &&
        u === "/api/v1/locations/shibuya-crossing/scenes" &&
        init?.method === "POST",
    );
    expect(postCallsBeforeValid).toHaveLength(0);

    // 3. Valid .glb uploads to POST /api/v1/locations/shibuya-crossing/scenes and renders viewer link
    await act(async () => {
      setFileInputFiles(fileInput, [
        makeFileFromBytes(makeValidGlbBytes(8), "walkable-rooftop.glb"),
      ]);
    });
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await flushMicrotasks();

    const postCallsAfterValid = fetchMock.mock.calls.filter(
      ([u, init]) =>
        typeof u === "string" &&
        u === "/api/v1/locations/shibuya-crossing/scenes" &&
        init?.method === "POST",
    );
    expect(postCallsAfterValid).toHaveLength(1);

    const viewerLink = container.querySelector(
      '[data-testid="scene-success-viewer-link"]',
    ) as HTMLAnchorElement | null;
    expect(viewerLink).not.toBeNull();
    expect(viewerLink?.getAttribute("href")).toBe("/locations/shibuya-crossing");
  });
});
