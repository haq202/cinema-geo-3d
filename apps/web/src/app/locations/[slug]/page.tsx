import { notFound } from "next/navigation";
import {
  LocationViewerShell,
  isValidLocationSlug,
} from "@/components/viewer/LocationViewerShell";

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
