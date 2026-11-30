/* Market deadline: the snapshot stores when the next jornada starts. */
import { league } from "./db.js";

export function marketLock() {
	const data = league();
	const closesAt = data.meta.marketClosesAt ? Date.parse(data.meta.marketClosesAt) : NaN;
	const hasDeadline = Number.isFinite(closesAt);
	return {
		locked: hasDeadline && Date.now() >= closesAt,
		round: data.meta.nextRound,
		closesAt: hasDeadline ? new Date(closesAt) : null,
	};
}

export function marketClosedError() {
	return Object.assign(
		new Error("El mercado está cerrado: la jornada ya ha empezado. Podrás fichar cuando terminen todos los partidos."),
		{ status: 403 },
	);
}
