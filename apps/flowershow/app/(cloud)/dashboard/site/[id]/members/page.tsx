import { redirect } from 'next/navigation';

/** The Members tab is now part of Access; old links and bookmarks land there. */
export default async function SiteMembersPage(props: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await props.params;
  redirect(`/site/${id}/access`);
}
