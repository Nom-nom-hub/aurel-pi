/** Spend and time brakes for one agent run: steps, minutes, tokens and cost. */

export interface BrakeLimits {
	/** Maximum assistant steps in one run. 0 disables the cap. */
	maxSteps: number;
	/** Maximum wall-clock minutes in one run. 0 disables the cap. */
	maxMinutes: number;
	/** Maximum total tokens (input + output + cache) in one run. 0 disables the cap. */
	maxTokens: number;
	/** Maximum estimated cost in USD in one run. 0 disables the cap. */
	maxCost: number;
}

export type BrakeKind = "steps" | "minutes" | "tokens" | "cost";

export const DEFAULT_BRAKE_LIMITS: BrakeLimits = {
	maxSteps: 30,
	maxMinutes: 120,
	maxTokens: 0,
	maxCost: 0,
};

export interface BrakeSnapshot extends BrakeLimits {
	/** Steps counted in the current run. */
	steps: number;
	/** Wall-clock time since the run started. */
	elapsedMs: number;
	/** Tokens counted in the current run. */
	tokens: number;
	/** Estimated cost in USD counted in the current run. */
	cost: number;
	/** First cap that was hit, when one was hit. */
	hit?: BrakeKind;
}

export interface BrakeUsage {
	tokens?: number;
	cost?: number;
}

function cleanLimit(value: number | undefined, fallback: number): number {
	if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return fallback;
	return value;
}

/** Fill missing or invalid values with defaults; 0 stays 0 and means off. */
export function normalizeBrakeLimits(limits: Partial<BrakeLimits> | undefined): BrakeLimits {
	return {
		maxSteps: cleanLimit(limits?.maxSteps, DEFAULT_BRAKE_LIMITS.maxSteps),
		maxMinutes: cleanLimit(limits?.maxMinutes, DEFAULT_BRAKE_LIMITS.maxMinutes),
		maxTokens: cleanLimit(limits?.maxTokens, DEFAULT_BRAKE_LIMITS.maxTokens),
		maxCost: cleanLimit(limits?.maxCost, DEFAULT_BRAKE_LIMITS.maxCost),
	};
}

export function formatBrakeAmount(value: number, kind: "tokens" | "cost"): string {
	if (kind === "cost") {
		if (value >= 100) return `$${value.toFixed(0)}`;
		if (value >= 1) return `$${value.toFixed(2)}`;
		return `$${value.toFixed(3).replace(/0+$/, "").replace(/\.$/, "")}`;
	}
	if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(value % 1_000_000 === 0 ? 0 : 1)}M`;
	if (value >= 1_000) return `${(value / 1_000).toFixed(value % 1_000 === 0 ? 0 : 1)}k`;
	return String(Math.round(value));
}

/** One balanced line for a cap that stopped a run. */
export function formatBrakeStop(kind: BrakeKind, snapshot: BrakeSnapshot): string {
	if (kind === "steps") {
		return `brakes: step cap reached (${snapshot.steps}/${snapshot.maxSteps} steps). stopped cleanly; work is kept. finished: work up to step ${snapshot.steps}. left: the rest of the run.`;
	}
	if (kind === "minutes") {
		const minutes = Math.floor(snapshot.elapsedMs / 60_000);
		return `brakes: time cap reached (${minutes}/${snapshot.maxMinutes} minutes). stopped cleanly; work is kept. finished: work up to ${snapshot.steps} ${snapshot.steps === 1 ? "step" : "steps"}. left: the rest of the run.`;
	}
	if (kind === "tokens") {
		return `brakes: token cap reached (${formatBrakeAmount(snapshot.tokens, "tokens")}/${formatBrakeAmount(snapshot.maxTokens, "tokens")} tokens). stopped cleanly; work is kept. finished: work up to ${snapshot.steps} ${snapshot.steps === 1 ? "step" : "steps"}. left: the rest of the run.`;
	}
	return `brakes: cost cap reached (${formatBrakeAmount(snapshot.cost, "cost")}/${formatBrakeAmount(snapshot.maxCost, "cost")}). stopped cleanly; work is kept. finished: work up to ${snapshot.steps} ${snapshot.steps === 1 ? "step" : "steps"}. left: the rest of the run.`;
}

/** Short cap status for the prompt strip and the goal report. */
export function formatBrakeStatus(snapshot: BrakeSnapshot): string {
	const parts: string[] = [];
	if (snapshot.maxSteps > 0) parts.push(`${snapshot.steps}/${snapshot.maxSteps} steps`);
	if (snapshot.maxMinutes > 0) parts.push(`${Math.floor(snapshot.elapsedMs / 60_000)}/${snapshot.maxMinutes}m`);
	if (snapshot.maxTokens > 0)
		parts.push(
			`${formatBrakeAmount(snapshot.tokens, "tokens")}/${formatBrakeAmount(snapshot.maxTokens, "tokens")} tok`,
		);
	if (snapshot.maxCost > 0)
		parts.push(`${formatBrakeAmount(snapshot.cost, "cost")}/${formatBrakeAmount(snapshot.maxCost, "cost")}`);
	return parts.length > 0 ? `brakes ${parts.join(" · ")}` : "brakes off";
}

export interface RunBrakesOptions {
	now?: () => number;
	startedAt?: number;
}

/** Tracks one run's usage and reports the first cap it crosses. */
export class RunBrakes {
	readonly limits: BrakeLimits;
	private readonly now: () => number;
	startedAt: number;
	steps = 0;
	tokens = 0;
	cost = 0;
	hit: BrakeKind | undefined;

	constructor(limits: Partial<BrakeLimits> | undefined, options: RunBrakesOptions = {}) {
		this.limits = normalizeBrakeLimits(limits);
		this.now = options.now ?? (() => Date.now());
		this.startedAt = options.startedAt ?? this.now();
	}

	restart(at: number = this.now()): void {
		this.startedAt = at;
		this.steps = 0;
		this.tokens = 0;
		this.cost = 0;
		this.hit = undefined;
	}

	elapsedMs(now: number = this.now()): number {
		return Math.max(0, now - this.startedAt);
	}

	addStep(count = 1): void {
		this.steps += Math.max(0, count);
	}

	addUsage(usage: BrakeUsage): void {
		const tokens = usage.tokens;
		const cost = usage.cost;
		if (typeof tokens === "number" && Number.isFinite(tokens) && tokens > 0) this.tokens += tokens;
		if (typeof cost === "number" && Number.isFinite(cost) && cost > 0) this.cost += cost;
	}

	/** Return the first cap reached, or undefined. The first hit is remembered. */
	check(now: number = this.now()): BrakeKind | undefined {
		if (this.hit) return this.hit;
		if (this.limits.maxSteps > 0 && this.steps >= this.limits.maxSteps) this.hit = "steps";
		else if (this.limits.maxMinutes > 0 && this.elapsedMs(now) >= this.limits.maxMinutes * 60_000)
			this.hit = "minutes";
		else if (this.limits.maxTokens > 0 && this.tokens >= this.limits.maxTokens) this.hit = "tokens";
		else if (this.limits.maxCost > 0 && this.cost >= this.limits.maxCost) this.hit = "cost";
		return this.hit;
	}

	snapshot(now: number = this.now()): BrakeSnapshot {
		return {
			...this.limits,
			steps: this.steps,
			elapsedMs: this.elapsedMs(now),
			tokens: this.tokens,
			cost: this.cost,
			...(this.hit ? { hit: this.hit } : {}),
		};
	}

	status(now: number = this.now()): string {
		return formatBrakeStatus(this.snapshot(now));
	}

	stopLine(now: number = this.now()): string | undefined {
		return this.hit ? formatBrakeStop(this.hit, this.snapshot(now)) : undefined;
	}
}
