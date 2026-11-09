export async function register() {
	if (process.env.NEXT_RUNTIME === "nodejs") {
		const [{ startScheduler }, { startHermesPicsartRunner }, { startNativeServerWorker }] =
			await Promise.all([
				import("./operations/scheduler.mjs"),
				import("./operations/hermes-picsart-runner.mjs"),
				import("./operations/native-server-worker.mjs"),
			]);
		startScheduler();
		startHermesPicsartRunner();
		startNativeServerWorker();
	}
}
