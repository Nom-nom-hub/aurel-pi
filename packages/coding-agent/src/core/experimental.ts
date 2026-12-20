export function areExperimentalFeaturesEnabled(): boolean {
	return (process.env.AUREL_EXPERIMENTAL ?? process.env.PI_EXPERIMENTAL) === "1";
}
