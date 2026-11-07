import { redirect } from "next/navigation";

/** Old links to the assistant land on the queue, keeping the task they point at. */
export default async function Page({
	searchParams,
}: {
	searchParams: Promise<{ task?: string }>;
}) {
	const { task } = await searchParams;
	redirect(
		task && /^[a-f0-9-]{36}$/.test(task)
			? "/fila?task=" + encodeURIComponent(task)
			: "/fila",
	);
}
