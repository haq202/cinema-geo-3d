import { notFound } from "next/navigation";
import { LocationViewerShell } from "@/components/viewer/LocationViewerShell";
import { isValidLocationSlug } from "@/lib/slug";

export interface LocationPageProps {
  params: {
    slug: string;
  };
}

export default function LocationPage({ params }: LocationPageProps) {
  const { slug } = params;

  if (!isValidLocationSlug(slug)) {
    notFound();
  }

  return <LocationViewerShell slug={slug} />;
}
