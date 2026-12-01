/* Live scores from the federation's \"jornada\" tab (same markup the site polls). */

const SOURCE =
	"https://www.basketaraba.com/actadigital/ajax/dameJornada.php?live=1&categoria=6a2fbbb01e150";
const UA =
	"Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";

function clean(text) {
	return String(text || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

function parseTeam(block) {
	const name = clean((block.match(/class="equipo-nombre[^"]*"[^>]*>([^<]+)</) || [])[1]);
	const id = (block.match(/href="equipo\/[0-9a-f]+\/([0-9a-f]+)"/) || [])[1] || "";
	const logo = (block.match(/<img src="([^"]+)"/) || [])[1] || "";
	const raw = clean((block.match(/class="marcador[^"]*"[^>]*>([\s\S]*?)<\/span>/) || [])[1]);
	const score = /^\d+$/.test(raw) ? Number(raw) : null;
	return { id, name, logo, score };
}

function parseArticle(className, body, group, groupId) {
	const status = className.includes("estado-live")
		? "live"
		: className.includes("estado-final")
			? "final"
			: className.includes("estado-suspendido")
				? "postponed"
				: "pending";
	const badge = clean((body.match(/class="badge[^"]*"[^>]*>([\s\S]*?)<\/span>/) || [])[1]);
	const time = clean((body.match(/class="hora"[^>]*>([\s\S]*?)<\/span>/) || [])[1]);
	const fecha = clean((body.match(/class="fecha"[^>]*>([\s\S]*?)<\/span>/) || [])[1]);
	const venue = clean((body.match(/class="pista"[^>]*>([\s\S]*?)<\/span>/) || [])[1]);
	const teams = body
		.split(/<div class="equipo(?: [^"]*)?">/)
		.slice(1)
		.map(parseTeam);
	if (teams.length < 2 || !teams[0].name || !teams[1].name) return null;
	return {
		status,
		group,
		groupId,
		badge,
		date: fecha || badge,
		time,
		venue,
		local: teams[0],
		away: teams[1],
		homeScore: teams[0].score,
		awayScore: teams[1].score,
	};
}

export function parseLive(html) {
	const matches = [];
	for (const section of String(html || "").split(/<section class="grupo">/).slice(1)) {
		const group = clean((section.match(/<h2>([\s\S]*?)<\/h2>/) || [])[1]);
		const groupId = (section.match(/verClasificacion\('([0-9a-f]+)'/) || [])[1] || null;
		const articles = /<article class="partido ([^"]*)"[^>]*>([\s\S]*?)<\/article>/g;
		let match;
		while ((match = articles.exec(section))) {
			const parsed = parseArticle(match[1], match[2], group, groupId);
			if (parsed) matches.push(parsed);
		}
	}
	const order = { live: 0, final: 1, pending: 2, postponed: 3 };
	matches.sort((a, b) => (order[a.status] - order[b.status]) || a.date.localeCompare(b.date, "es"));
	return matches;
}

export async function fetchLive() {
	let response;
	try {
		response = await fetch(SOURCE, {
			headers: { "User-Agent": UA, Accept: "text/html" },
			cache: "no-store",
			signal: AbortSignal.timeout(9000),
		});
	} catch {
		throw Object.assign(new Error("No se pudo consultar el marcador en directo"), { status: 502 });
	}
	if (!response.ok) {
		throw Object.assign(new Error("No se pudo consultar el marcador en directo"), { status: 502 });
	}
	return {
		updatedAt: new Date().toISOString(),
		matches: parseLive(await response.text()),
	};
}
