export async function register() {
	if (process.env.NEXT_RUNTIME === "nodejs") {
		const [{ startScheduler }, { startHermesPicsartRunner }] =
			await Promise.all([
				import("./operations/scheduler.mjs"),
				import("./operations/hermes-picsart-runner.mjs"),
			]);
		startScheduler();
		startHermesPicsartRunner();
	}
}
