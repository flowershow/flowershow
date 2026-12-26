import { CustomNotFound } from '@/components/public/custom-not-found';
import { notFoundSignal } from '@/lib/not-found-signal';

// See notFoundSignal: this element is rendered for every page view and only
// shown on a 404.
export default async function NotFound() {
  return <CustomNotFound site={await notFoundSignal().promise} />;
}
