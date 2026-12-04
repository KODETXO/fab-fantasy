/* CMF Fantasy — CADETE MASCULINA FEDERADA (Álava)
   Static app: reads data/league.json, no backend. */
(function () {
	"use strict";

	const DATA_URL = "data/league.json";
	const STORAGE_KEY = "cmf-fantasy-v1";
	const PAGE_SIZE = 20;
	const ALL_GROUPS = "ambos";

	const API_URL = "/api";

	const state = {
		data: null,
		tab: "jornada",
		group: null,
		search: "",
		teamFilter: "",
		sortKey: "fp",
		sortDir: -1,
		page: 0,
		user: null,
		teams: [],
		authMode: "login",
		authError: "",
		authEmail: "",
		createOpen: false,
		standings: [],
		ligaLoaded: false,
		ligaLoading: false,
		ligaError: "",
		ligaGroup: "",
		leagues: [],
		leagueId: null,
		leagueDetail: null,
		leagueCreateOpen: false,
		leagueJoinOpen: false,
		leagueCreateGroup: "",
		liveMatches: [],
		liveUpdatedAt: null,
		liveLoaded: false,
		liveLoading: false,
		liveError: "",
	};

	let squad = { id: null, name: "Mi quinteto", groupId: null, players: [], captain: null };
	let guestSquad = { id: null, name: "Mi quinteto", groupId: null, players: [], captain: null };

	// ------------------------------------------------------------ helpers
	const $ = (sel, root) => (root || document).querySelector(sel);
	const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

	function esc(str) {
		return String(str == null ? "" : str)
			.replace(/&/g, "&amp;")
			.replace(/</g, "&lt;")
			.replace(/>/g, "&gt;")
			.replace(/"/g, "&quot;");
	}

	function fmt(n, digits) {
		if (n == null || n === "" || Number.isNaN(n)) return "—";
		const d = digits == null ? 1 : digits;
		return Number(n).toLocaleString("es-ES", {
			minimumFractionDigits: d,
			maximumFractionDigits: d,
		});
	}

	function teamById(id) {
		return (state.data.teams || []).find((t) => t.id === id);
	}

	function logo(team, cls) {
		if (!team || !team.logo) {
			const initials = (team && team.name ? team.name : "?")
				.split(/\s+/).slice(0, 2).map((w) => w[0]).join("");
			return '<span class="logo ' + (cls || "") + ' logo-fallback">' + esc(initials) + "</span>";
		}
		return '<img class="logo ' + (cls || "") + '" src="' + esc(team.logo) + '" alt="" loading="lazy" onerror="this.style.visibility=\'hidden\'">';
	}

	function playerById(id) {
		return state.data.players.find((p) => p.id === id);
	}

	function groupShort(groupId) {
		if (groupId === ALL_GROUPS) return "Ambos grupos";
		const group = (state.data.groups || []).find((g) => g.id === groupId);
		return group ? groupName(group) : "";
	}

	// A team only fields players from its own group (or from both, if mixed).
	function marketTeams() {
		const gid = squad.groupId;
		if (!gid || gid === ALL_GROUPS) return state.data.teams;
		return state.data.teams.filter((t) => t.groupId === gid);
	}

	function marketPlayers() {
		const gid = squad.groupId;
		if (!gid || gid === ALL_GROUPS) return state.data.players;
		return state.data.players.filter((p) => p.groupId === gid);
	}

	function usedCredits() {
		return squad.players.reduce((sum, id) => {
			const p = playerById(id);
			return sum + (p ? p.price : 0);
		}, 0);
	}

	function clubCount(teamId) {
		return squad.players.filter((id) => {
			const p = playerById(id);
			return p && p.teamId === teamId;
		}).length;
	}

	function roundFp(player) {
		if (!player) return 0;
		const entry = player.log && player.log.find((l) => l.round === state.data.meta.nextRound);
		return entry ? entry.fp : player.avgFp || 0;
	}

	// ------------------------------------------------------- mercado/jornada
	const MADRID_TZ = "Europe/Madrid";

	function madridOffset(date) {
		const parts = {};
		new Intl.DateTimeFormat("en-US", {
			timeZone: MADRID_TZ,
			hourCycle: "h23",
			year: "numeric", month: "2-digit", day: "2-digit",
			hour: "2-digit", minute: "2-digit", second: "2-digit",
		}).formatToParts(date).forEach((p) => { parts[p.type] = p.value; });
		const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
		return asUtc - date.getTime();
	}

	// dd/mm/yyyy (+ hora opcional) en horario peninsular.
	function madridDate(dateStr, timeStr) {
		const m = String(dateStr || "").match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
		if (!m) return null;
		const t = String(timeStr || "").match(/^(\d{1,2}):(\d{2})/);
		const guess = Date.UTC(+m[3], +m[2] - 1, +m[1], t ? +t[1] : 0, t ? +t[2] : 0);
		return new Date(guess - madridOffset(new Date(guess)));
	}

	// Cada equipo se bloquea al empezar SU partido; el resto sigue en el mercado.
	let teamLockCache = { at: 0, set: new Set() };

	function lockedTeamSet() {
		if (Date.now() - teamLockCache.at < 10000) return teamLockCache.set;
		const earliest = new Map();
		for (const game of state.data.games) {
			if (game.played) continue;
			const dt = madridDate(game.date || game.calendarDate, game.time);
			if (!dt) continue;
			for (const team of [game.local, game.visitante]) {
				if (!team || !team.id) continue;
				const ts = dt.getTime();
				const prev = earliest.get(team.id);
				if (prev == null || ts < prev) earliest.set(team.id, ts);
			}
		}
		const locked = new Set();
		for (const [id, ts] of earliest) {
			if (ts <= Date.now()) locked.add(id);
		}
		teamLockCache = { at: Date.now(), set: locked };
		return locked;
	}

	function isPlayerLocked(id) {
		const player = playerById(id);
		return Boolean(player && lockedTeamSet().has(player.teamId));
	}

	function marketInfo() {
		const meta = state.data.meta;
		const now = Date.now();
		const scheduled = state.data.games
			.filter((g) => !g.played)
			.map((g) => ({ game: g, at: madridDate(g.date || g.calendarDate, g.time) }))
			.filter((x) => x.at)
			.sort((a, b) => a.at - b.at);
		const first = scheduled[0] || null;
		const next = scheduled.find((x) => x.at.getTime() > now) || first;
		let lockAt = meta.marketClosesAt ? new Date(meta.marketClosesAt) : null;
		if (!lockAt || Number.isNaN(lockAt.getTime())) lockAt = first ? first.at : null;
		const nextAt = next ? next.at : lockAt;
		const closesLabel = nextAt
			? new Intl.DateTimeFormat("es-ES", {
				timeZone: MADRID_TZ, weekday: "short", day: "numeric", month: "short",
				hour: "2-digit", minute: "2-digit",
			}).format(nextAt)
			: "";
		return {
			round: meta.nextRound,
			targetRound: next ? next.game.round : meta.nextRound,
			targetDate: next ? next.game.date || next.game.calendarDate || "" : "",
			lockAt,
			nextAt,
			closesLabel,
			locked: Boolean(lockAt && now >= lockAt.getTime()),
		};
	}

	function countdownText(target) {
		const ms = target.getTime() - Date.now();
		if (ms <= 0) return "En juego";
		const total = Math.floor(ms / 1000);
		const days = Math.floor(total / 86400);
		const h = Math.floor((total % 86400) / 3600);
		const m = Math.floor((total % 3600) / 60);
		const s = total % 60;
		const clock = [h, m, s].map((n) => String(n).padStart(2, "0")).join(":");
		return (days > 0 ? days + "d " : "") + clock;
	}

	let countdownTimer = null;

	function startCountdown() {
		clearInterval(countdownTimer);
		countdownTimer = null;
		const el = $("#countdownText");
		if (!el) return;
		const info = marketInfo();
		const target = info.nextAt || info.lockAt;
		if (!target) return;
		countdownTimer = setInterval(() => {
			const node = $("#countdownText");
			if (!node) {
				clearInterval(countdownTimer);
				countdownTimer = null;
				return;
			}
			node.textContent = countdownText(target);
		}, 1000);
	}

	function countdownCard() {
		const info = marketInfo();
		const target = info.nextAt || info.lockAt;
		if (!target) return "";
		return (
			'<section class="countdown' + (info.locked ? " locked" : "") + '">' +
				'<div class="countdown-main">' +
					'<span class="countdown-kicker">Próximo partido · J' + info.targetRound +
						(info.targetDate ? " · " + esc(info.targetDate) : "") + "</span>" +
					'<strong id="countdownText">' + countdownText(target) + "</strong>" +
				"</div>" +
				'<p class="countdown-note">' + (info.locked
					? "Solo están bloqueados los equipos que ya han empezado. Siguiente partido: " + esc(info.closesLabel) + "."
					: "Siguiente partido: " + esc(info.closesLabel) + ". Desde ahí se bloquean los equipos que vayan jugando.") +
				"</p>" +
				'<button class="btn btn-sm btn-primary" data-goto="jugadores">Ir al mercado</button>' +
			"</section>"
		);
	}

	function marketNotice() {
		const locked = lockedTeamSet();
		if (!locked.size) return "";
		return (
			'<div class="alert"><b>Mercado en juego.</b> Los jugadores de equipos que ya han empezado ' +
			"su partido no se pueden fichar; el resto sigue disponible." +
			' <button class="btn btn-sm btn-ghost" data-goto="jornada">Ver jornada</button></div>'
		);
	}

	function squadPoints(ids, captainId, useRound) {
		return ids.reduce((sum, id) => {
			const p = playerById(id);
			if (!p) return sum;
			const base = useRound ? roundFp(p) : p.avgFp || 0;
			return sum + base * (id === captainId ? 2 : 1);
		}, 0);
	}

	function toast(msg) {
		const el = $("#toast");
		el.textContent = msg;
		el.classList.add("show");
		clearTimeout(toast._t);
		toast._t = setTimeout(() => el.classList.remove("show"), 2200);
	}

	// ------------------------------------------------------------ accounts
	async function api(path, options) {
		const opts = options || {};
		const res = await fetch(API_URL + path, {
			method: opts.method || "GET",
			credentials: "same-origin",
			headers: opts.body ? { "Content-Type": "application/json" } : undefined,
			body: opts.body,
		});
		let data = null;
		try {
			data = await res.json();
		} catch (err) {
			data = null;
		}
		if (!res.ok) {
			const error = new Error((data && data.error) || "No se pudo conectar con el servidor");
			error.status = res.status;
			throw error;
		}
		return data;
	}

	function cloneSquad(source) {
		return {
			id: source.id || null,
			name: source.name || "Mi quinteto",
			groupId: source.groupId || null,
			players: (source.players || []).slice(),
			captain: source.captain || null,
		};
	}

	function loadGuestSquad() {
		try {
			const raw = localStorage.getItem(STORAGE_KEY);
			const parsed = raw ? JSON.parse(raw) || {} : {};
			const players = (Array.isArray(parsed.players) ? parsed.players : []).filter((id) => playerById(id));
			guestSquad = {
				id: null,
				name: "Mi quinteto",
				groupId: null,
				players: players.slice(0, state.data.meta.squadSize),
				captain: players.includes(parsed.captain) ? parsed.captain : players[0] || null,
			};
		} catch (err) {
			console.warn("No se pudo cargar el equipo guardado", err);
			guestSquad = cloneSquad({});
		}
	}

	let saveTimer = null;

	function saveSquad() {
		if (state.user && squad.id) return queueSave();
		guestSquad = cloneSquad(squad);
		try {
			localStorage.setItem(STORAGE_KEY, JSON.stringify({
				name: guestSquad.name,
				players: guestSquad.players,
				captain: guestSquad.captain,
			}));
		} catch (err) {
			console.warn("No se pudo guardar el equipo", err);
		}
	}

	function queueSave() {
		clearTimeout(saveTimer);
		saveTimer = setTimeout(pushSquad, 350);
	}

	async function pushSquad() {
		if (!state.user || !squad.id) return;
		try {
			const data = await api("/teams/" + squad.id, {
				method: "PUT",
				body: JSON.stringify({ name: squad.name, players: squad.players, captain: squad.captain }),
			});
			const index = state.teams.findIndex((t) => t.id === data.team.id);
			if (index >= 0) state.teams[index] = data.team;
		} catch (err) {
			toast(err.message);
		}
	}

	async function restoreSession() {
		try {
			applySession(await api("/me"));
			return true;
		} catch (err) {
			if (err.status && err.status !== 401) console.warn("Sesión no disponible", err);
			return false;
		}
	}

	function applySession(data) {
		state.user = data.user || null;
		state.teams = data.teams || [];
		resetLiga();
		if (state.teams.length) {
			selectTeam(state.teams[0].id, true);
		} else {
			squad = cloneSquad({});
		}
	}

	function selectTeam(id, silent) {
		const team = state.teams.find((t) => t.id === id) || state.teams[0];
		if (!team) return;
		squad = {
			id: team.id,
			name: team.name,
			groupId: team.groupId,
			players: (team.players || []).slice(),
			captain: team.captain || null,
		};
		if (!squad.captain && squad.players.length) squad.captain = squad.players[0];
		state.teamFilter = "";
		state.page = 0;
		if (!silent) {
			updateSquadBadge();
			render();
		}
	}

	async function createTeam(groupId, name) {
		const data = await api("/teams", {
			method: "POST",
			body: JSON.stringify({ groupId, teamName: name }),
		});
		state.teams.push(data.team);
		state.createOpen = false;
		selectTeam(data.team.id);
		toast(data.team.name + " creado");
	}

	async function removeTeam(id) {
		if (!window.confirm("¿Borrar este equipo? No se puede deshacer.")) return;
		try {
			await api("/teams/" + encodeURIComponent(id), { method: "DELETE" });
			state.teams = state.teams.filter((t) => t.id !== id);
			if (state.teams.length) {
				selectTeam(state.teams[0].id, true);
			} else {
				squad = cloneSquad({});
				state.teamFilter = "";
				state.page = 0;
			}
			state.createOpen = false;
			state.ligaLoaded = false;
			updateSquadBadge();
			render();
			toast("Equipo borrado");
		} catch (err) {
			toast(err.message);
		}
	}

	async function logout() {
		try {
			await api("/auth/logout", { method: "POST" });
		} catch (err) {
			console.warn(err);
		}
		clearTimeout(saveTimer);
		state.user = null;
		state.teams = [];
		state.createOpen = false;
		resetLiga();
		squad = cloneSquad(guestSquad);
		updateSquadBadge();
		render();
		toast("Sesión cerrada");
	}

	function renderAccount() {
		const el = $("#account");
		if (!el) return;
		if (state.user) {
			el.innerHTML =
				'<button class="who" id="nickBtn" title="Cambiar apodo">' + esc(state.user.nickname || "Sin apodo") + "</button>" +
				'<button class="btn btn-sm btn-ghost" id="logoutBtn">Salir</button>';
		} else {
			el.innerHTML =
				'<button class="btn btn-sm" data-auth="login">Entrar</button>' +
				'<button class="btn btn-sm btn-primary" data-auth="signup">Crear cuenta</button>';
		}
	}

	function openAuth(mode) {
		state.authMode = mode === "signup" ? "signup" : "login";
		state.authError = "";
		state.authEmail = "";
		renderAuthModal();
	}

	function renderAuthModal() {
		const signup = state.authMode === "signup";
		const seed = signup ? guestSeed() : { players: [], captain: null, groupId: null };
		const modes = [["login", "Entrar"], ["signup", "Crear cuenta"]];
		const tabs = modes.map(([mode, label]) =>
			'<button class="chip' + (state.authMode === mode ? " active" : "") + '" data-auth="' + mode + '">' + label + "</button>"
		).join("");

		const groups = state.data.groups.concat([{ id: ALL_GROUPS, name: "Ambos grupos" }]).map((g, i) => {
			const all = g.id === ALL_GROUPS;
			const clubs = all ? state.data.teams.length : state.data.teams.filter((t) => t.groupId === g.id).length;
			const players = all ? state.data.players.length : state.data.players.filter((p) => p.groupId === g.id).length;
			const checked = seed.groupId ? g.id === seed.groupId : i === 0;
			return (
				'<label class="group-option"><input type="radio" name="groupId" value="' + esc(g.id) + '"' + (checked ? " checked" : "") + ">" +
				"<div><b>" + esc(groupName(g)) + "</b><span>" + clubs + " clubes · " + players + " jugadores en el mercado</span></div></label>"
			);
		}).join("");

		$("#modalBody").innerHTML =
			'<div class="auth-head"><h2 id="modalName">' + (signup ? "Crea tu cuenta" : "Entra en tu cuenta") + "</h2><p>" +
				(signup
					? "Elige el grupo de tu primer equipo, o mezcla los dos grupos. Después podrás crear más equipos."
					: "Tus equipos guardados te esperan.") +
				"</p></div>" +
			'<div class="chips" style="margin-top:14px">' + tabs + "</div>" +
			'<form class="auth-form" id="authForm" data-mode="' + state.authMode + '">' +
				'<div class="field"><label for="authEmail">Email</label><input id="authEmail" name="email" type="email" autocomplete="email" required value="' + esc(state.authEmail) + '"></div>' +
				'<div class="field"><label for="authPassword">Contraseña</label><input id="authPassword" name="password" type="password" minlength="8" required autocomplete="' + (signup ? "new-password" : "current-password") + '"></div>' +
				(signup
					? '<div class="field"><label for="authNickname">Apodo</label><input id="authNickname" name="nickname" minlength="3" maxlength="20" required autocomplete="nickname" placeholder="Cómo te verán los demás"></div>'
					: "") +
				(signup
					? seed.groupId
						? '<div class="alert ok" style="margin:0">Tu quinteto de invitado (' + seed.players.length +
							" jugadores) se guardará completo en tu primer equipo · <b>" + esc(groupShort(seed.groupId)) + "</b></div>"
						: '<fieldset class="group-picker"><legend>¿En qué grupo quieres tu primer equipo?</legend>' + groups + "</fieldset>"
					: "") +
				'<div class="form-error" id="authError">' + esc(state.authError) + "</div>" +
				'<button class="btn btn-primary" type="submit" id="authSubmit">' + (signup ? "Crear cuenta y equipo" : "Entrar") + "</button>" +
			"</form>" +
			'<p class="auth-note">' +
				(signup
					? seed.groupId
						? "Tu quinteto de invitado se guarda automáticamente con la cuenta."
						: "Tu quinteto de invitado se copia a tu primer equipo si sus jugadores son de ese grupo."
					: "¿No tienes cuenta? Cambia a «Crear cuenta».") +
				"</p>";

		$("#playerModal").classList.add("open");
		$("#playerModal").setAttribute("aria-hidden", "false");
		const email = $("#authEmail");
		if (email && !state.authEmail) email.focus();
	}

	// El quinteto de invitado se guarda tal cual: su grupo sale de los jugadores
	// ("ambos" si mezcla los dos grupos).
	function guestSeed() {
		if (state.user) return { players: [], captain: null, groupId: null };
		const players = squad.players.filter((id) => playerById(id));
		const groups = new Set(players.map((id) => playerById(id).groupId));
		return {
			players,
			captain: players.includes(squad.captain) ? squad.captain : players[0] || null,
			groupId: players.length ? (groups.size === 1 ? playerById(players[0]).groupId : ALL_GROUPS) : null,
		};
	}

	function clearGuestSquad() {
		guestSquad = cloneSquad({});
		try {
			localStorage.removeItem(STORAGE_KEY);
		} catch (err) {
			console.warn("No se pudo borrar el quinteto de invitado", err);
		}
	}

	async function submitAuth(form) {
		const data = new FormData(form);
		const mode = form.dataset.mode;
		const email = String(data.get("email") || "").trim();
		const password = String(data.get("password") || "");
		const nickname = String(data.get("nickname") || "").trim();
		const button = form.querySelector("#authSubmit");
		state.authError = "";
		state.authEmail = email;
		if (button) {
			button.disabled = true;
			button.textContent = "Un momento…";
		}
		try {
			if (mode === "signup") {
				const seed = guestSeed();
				const allowedPlayers = seed.players.filter((id) => !isPlayerLocked(id));
				const dropped = seed.players.length - allowedPlayers.length;
				const captain = allowedPlayers.includes(seed.captain) ? seed.captain : allowedPlayers[0] || null;
				const groupId = seed.groupId || String(data.get("groupId") || "");
				if (!groupId) throw new Error("Elige el grupo de tu primer equipo");
				const payload = await api("/auth/signup", {
					method: "POST",
					body: JSON.stringify({
						email, password, nickname, groupId,
						players: allowedPlayers,
						captain,
					}),
				});
				applySession(payload);
				closeModal();
				if (allowedPlayers.length) clearGuestSquad();
				updateSquadBadge();
				toast(dropped
					? "Cuenta creada. " + dropped + (dropped === 1 ? " jugador ya estaba jugando" : " jugadores ya estaban jugando") + " y no se guardó"
					: allowedPlayers.length ? "Cuenta creada. Tu quinteto se ha guardado" : "Cuenta creada. ¡A fichar!");
				go("quinteto");
			} else {
				const payload = await api("/auth/login", {
					method: "POST",
					body: JSON.stringify({ email, password }),
				});
				applySession(payload);
				closeModal();
				updateSquadBadge();
				toast("Bienvenido de nuevo");
				go("quinteto");
			}
		} catch (err) {
			state.authError = err.message;
			renderAuthModal();
		}
	}

	function bestCaptain() {
		return squad.players
			.map((id) => playerById(id))
			.filter(Boolean)
			.sort((a, b) => b.avgFp - a.avgFp)[0]?.id || null;
	}

	function addPlayer(id) {
		const p = playerById(id);
		if (!p) return;
		if (isPlayerLocked(id)) {
			toast("Ese equipo ya está jugando: no puedes ficharlo");
			return;
		}
		if (state.user && !squad.id) {
			toast("Crea un equipo antes de fichar jugadores");
			return;
		}
		if (squad.groupId && squad.groupId !== ALL_GROUPS && p.groupId !== squad.groupId) return toast("Ese jugador es de otro grupo");
		const meta = state.data.meta;
		if (squad.players.includes(id)) return toast("Ese jugador ya está en tu quinteto");
		if (squad.players.length >= meta.squadSize) return toast("Tu quinteto ya está completo");
		if (clubCount(p.teamId) >= meta.maxPerClub) return toast("Máximo 2 jugadores por club");
		if (usedCredits() + p.price > meta.budget) return toast("No te queda presupuesto para ese fichaje");

		squad.players.push(id);
		if (!squad.captain) squad.captain = id;
		saveSquad();
		toast(p.name + " fichado" + (state.user ? "" : " · sin cuenta no se guardará"));
		updateSquadBadge();
		render();
	}

	function removePlayer(id) {
		squad.players = squad.players.filter((x) => x !== id);
		if (squad.captain === id) squad.captain = bestCaptain();
		saveSquad();
		updateSquadBadge();
		render();
	}

	function toggleCaptain(id) {
		squad.captain = squad.captain === id ? null : id;
		saveSquad();
		render();
	}

	function updateSquadBadge() {
		$("#squadCount").textContent = squad.players.length + "/" + state.data.meta.squadSize;
	}

	// ------------------------------------------------------------ shared UI
	function groupName(group) {
		return group.name.replace(/-CAD\.MAS\.FED$/i, "").replace(/^GRUPO\s+/i, "Grupo ");
	}

	function gameRow(game, played) {
		const home = game.local;
		const away = game.visitante;
		const postponed = !game.played && game.round < state.data.meta.nextRound;
		const score = game.played
			? '<div class="fixture-score">' + game.homeScore + " · " + game.awayScore + "</div>"
			: '<div class="fixture-score">vs<small>' + esc((game.time || "").slice(0, 5) || "por jugar") + "</small></div>";
		const meta = [
			game.venue ? esc(game.venue) : "",
			game.time && game.played ? esc(game.time) + " h" : "",
		].filter(Boolean).join(" · ");
		return (
			'<div class="fixture">' +
				'<div class="fixture-team">' + logo(home) + "<span>" + esc(home.name) + "</span></div>" +
				score +
				'<div class="fixture-team away">' + logo(away) + "<span>" + esc(away.name) + "</span></div>" +
				'<div class="fixture-meta">' +
					(postponed || game.postponed ? '<span class="tag tag-apt">Aplazado · J' + game.round + "</span>" : "") +
					'<span>' + esc(game.date || "") + "</span>" +
					(meta ? "<span>" + meta + "</span>" : "") + "</div>" +
			"</div>"
		);
	}

	function gamesForRound(round, groupId) {
		return state.data.games.filter((g) => g.round === round && (!groupId || g.groupId === groupId));
	}

	function groupCard(group, round, played) {
		const games = gamesForRound(round, group.id);
		const body = games.length
			? games.map((g) => gameRow(g, played)).join("")
			: '<div class="empty"><div class="big">🏀</div><p>Sin partidos en esta jornada.</p></div>';
		return (
			'<section class="card">' +
				'<div class="card-head"><h3>' + esc(groupName(group)) + '</h3><span class="tag">' +
					(played ? "J" + round : "J" + round) + "</span></div>" +
				'<div class="card-body">' + body + "</div>" +
			"</section>"
		);
	}

	// ------------------------------------------------------------ views
	function renderHero() {
		const meta = state.data.meta;
		const teams = state.data.teams.length;
		const players = state.data.players.length;
		return (
			'<section class="hero">' +
				'<span class="hero-kicker">Liga fantasy · Álava · Temporada ' + esc(meta.season) + "</span>" +
				"<h1>Cadete Masculina Federada</h1>" +
				'<p class="lead">Ficha con créditos limitados, arma tu quinteto y suma los puntos reales de cada jornada. ' +
					"Estadísticas oficiales de la Federación Alavesa de Baloncesto.</p>" +
				'<div class="hero-stats">' +
					'<div class="hero-stat"><b>' + teams + "</b><span>Equipos</span></div>" +
					'<div class="hero-stat"><b>' + players + "</b><span>Jugadores</span></div>" +
					'<div class="hero-stat"><b>' + meta.nextRound + "</b><span>Próxima jornada</span></div>" +
					'<div class="hero-stat"><b>' + fmt(meta.budget, 0) + "</b><span>Créditos</span></div>" +
				"</div>" +
			"</section>"
		);
	}

	function viewJornada() {
		const meta = state.data.meta;
		const lastPlayed = Math.max.apply(null, state.data.games.filter((g) => g.played).map((g) => g.round));
		const top = state.data.players.slice().sort((a, b) => b.fp - a.fp).slice(0, 5);
		const topRows = top.map((p, i) => {
			const team = { name: p.team, logo: (teamById(p.teamId) || {}).logo };
			return (
				"<tr>" +
					'<td><span class="pos' + (i === 0 ? " top" : "") + '">' + (i + 1) + "</span></td>" +
					'<td class="left"><div class="player-cell" data-player="' + esc(p.id) + '">' + logo(team, "sm") +
						'<div><span class="name">' + esc(p.name) + '</span><span class="sub">' + esc(p.team) + "</span></div></div></td>" +
					'<td class="num-strong">' + p.pts + "</td>" +
					'<td class="price">' + p.price + "</td>" +
					'<td class="pts-strong">' + fmt(p.fp) + "</td>" +
				"</tr>"
			);
		}).join("");

		const postponed = state.data.games
			.filter((g) => !g.played && g.round < meta.nextRound)
			.slice()
			.sort((a, b) => String(a.date || "").localeCompare(String(b.date || ""), "es"));
		const postponedHtml = postponed.length
			? '<div class="section-head"><h2>Aplazados pendientes</h2><span class="sub">Partidos de jornadas anteriores aún sin jugar</span></div>' +
				'<div class="grid-2">' +
				state.data.groups.map((g) => {
					const list = postponed.filter((x) => x.groupId === g.id);
					if (!list.length) return "";
					return '<section class="card"><div class="card-head"><h3>' + esc(groupName(g)) +
						'</h3><span class="tag tag-apt">Aplazado</span></div>' +
						'<div class="card-body">' + list.map((x) => gameRow(x, false)).join("") + "</div></section>";
				}).join("") +
				"</div>"
			: "";

		const resolved = state.data.games
			.filter((g) => g.played && g.postponed)
			.slice()
			.sort((a, b) => a.round - b.round);
		const resolvedHtml = resolved.length
			? '<div class="section-head"><h2>Aplazados resueltos</h2><span class="sub">Partidos de jornadas anteriores ya jugados</span></div>' +
				'<div class="grid-2">' +
				state.data.groups.map((g) => {
					const list = resolved.filter((x) => x.groupId === g.id);
					if (!list.length) return "";
					return '<section class="card"><div class="card-head"><h3>' + esc(groupName(g)) +
						'</h3><span class="tag tag-apt">Aplazado</span></div>' +
						'<div class="card-body">' + list.map((x) => gameRow(x, true)).join("") + "</div></section>";
				}).join("") +
				"</div>"
			: "";

		return (
			renderHero() +
			countdownCard() +
			postponedHtml +
			resolvedHtml +
			'<div class="section-head"><h2>Próxima jornada</h2>' +
				'<span class="sub">Jornada ' + meta.nextRound + " · " + esc((gamesForRound(meta.nextRound)[0] || {}).date || "") + "</span></div>" +
			'<div class="grid-2">' +
				state.data.groups.map((g) => groupCard(g, meta.nextRound, false)).join("") +
			"</div>" +

			'<div class="section-head"><h2>Últimos resultados</h2>' +
				'<span class="sub">Jornada ' + lastPlayed + "</span></div>" +
			'<div class="grid-2">' +
				state.data.groups.map((g) => groupCard(g, lastPlayed, true)).join("") +
			"</div>" +

			'<div class="section-head"><h2>Top fantasy de la temporada</h2>' +
				'<span class="sub">Puntos fantasy acumulados</span></div>' +
			'<div class="card"><div class="card-body tight"><div class="table-wrap"><table class="data">' +
				"<thead><tr><th>#</th><th class='left'>Jugador</th><th>PTS</th><th>Precio</th><th>FP</th></tr></thead>" +
				"<tbody>" + topRows + "</tbody></table></div></div></div>" +

			'<div class="rules">' +
				'<span class="rule">Punto anotado <b>+1</b></span>' +
				'<span class="rule">Triple <b>+1</b></span>' +
				'<span class="rule">Tiro libre <b>+0,5</b></span>' +
				'<span class="rule">Falta personal <b>−1</b></span>' +
				'<span class="rule">Capitán <b>×2</b></span>' +
			"</div>"
		);
	}

	// ------------------------------------------------------------ live
	async function loadLive(silent) {
		if (state.liveLoading) return;
		state.liveLoading = true;
		if (!silent) state.liveError = "";
		try {
			const data = await api("/live");
			state.liveMatches = Array.isArray(data.matches) ? data.matches : [];
			state.liveUpdatedAt = data.updatedAt || new Date().toISOString();
			state.liveError = "";
		} catch (err) {
			state.liveError = err.message;
		}
		state.liveLoading = false;
		state.liveLoaded = true;
	}

	function liveTime(value) {
		if (!value) return "";
		const date = new Date(value);
		return Number.isNaN(date.getTime()) ? "" : date.toLocaleTimeString("es-ES", {
			hour: "2-digit", minute: "2-digit", second: "2-digit",
		});
	}

	function liveGroupName(name) {
		return String(name || "").replace(/-CAD\.MAS\.FED$/i, "").replace(/^GRUPO\s+/i, "Grupo ");
	}

	function liveMatchCard(match) {
		const isLive = match.status === "live";
		const isFinal = match.status === "final";
		const status = isLive ? (match.badge || "En directo")
			: isFinal ? "Final"
				: match.status === "postponed" ? "Aplazado" : "Próximo";
		const score = (team) => (isLive || isFinal) && team.score != null ? String(team.score) : "–";
		const team = (side) =>
			'<div class="live-team"><div>' + logo({ name: side.name, logo: "" }, "sm") +
			"<span>" + esc(side.name) + "</span></div><b>" + score(side) + "</b></div>";
		return (
			'<article class="live-match' + (isLive ? " is-live" : isFinal ? " is-final" : "") + '">' +
				'<div class="live-match-top">' +
					'<span class="live-group">' + esc(liveGroupName(match.group)) + "</span>" +
					'<span class="live-badge">' + (isLive ? "<i></i>" : "") + esc(status) + "</span>" +
				"</div>" +
				team(match.local) + team(match.away) +
				'<div class="live-match-foot"><span>' + esc(match.date || "") +
					(match.time ? " · " + esc(match.time) : "") + "</span>" +
					(match.venue ? "<span>" + esc(match.venue) + "</span>" : "") + "</div>" +
				"</article>"
		);
	}

	function viewLive() {
		if (!state.liveLoaded && !state.liveLoading) {
			loadLive().then(() => {
				if (state.tab === "live") render();
			});
		}
		const matches = state.liveMatches || [];
		const liveCount = matches.filter((m) => m.status === "live").length;
		const updated = liveTime(state.liveUpdatedAt);
		const body = state.liveError
			? '<div class="alert">' + esc(state.liveError) +
				' <button class="btn btn-sm btn-ghost" data-live-refresh>Reintentar</button></div>'
			: !state.liveLoaded
				? '<div class="empty"><div class="big">📡</div><p>Cargando el marcador…</p></div>'
				: matches.length
					? '<div class="live-grid">' + matches.map(liveMatchCard).join("") + "</div>"
					: '<div class="empty"><div class="big">🏀</div><p>No hay partidos en directo ahora mismo.</p>' +
						'<p class="dim">Este marcador se actualiza cada 30 segundos.</p></div>';
		return (
			'<div class="section-head"><h2>LIVE</h2><span class="sub">' +
				(liveCount ? liveCount + (liveCount === 1 ? " partido en directo" : " partidos en directo") : "Marcador de la federación") +
				(updated ? " · " + updated : "") + "</span></div>" +
			'<div class="live-toolbar"><span class="live-pulse"></span> Actualización automática cada 30 s' +
				'<button class="btn btn-sm btn-ghost" data-live-refresh' + (state.liveLoading ? " disabled" : "") + ">" +
				(state.liveLoading ? "Actualizando…" : "Actualizar ahora") + "</button></div>" +
			body
		);
	}

	let liveTimer = null;

	function startLiveTimer() {
		clearInterval(liveTimer);
		liveTimer = null;
		if (state.tab !== "live") return;
		liveTimer = setInterval(async () => {
			if (state.tab !== "live" || state.liveLoading) return;
			await loadLive(true);
			if (state.tab === "live") render();
		}, 30000);
	}

	function viewClasificacion() {
		const groups = state.data.groups;
		if (!state.group) state.group = groups[0].id;
		const group = groups.find((g) => g.id === state.group) || groups[0];

		const chips = groups.map((g) =>
			'<button class="chip' + (g.id === group.id ? " active" : "") + '" data-group="' + g.id + '">' +
			esc(groupName(g)) + "</button>"
		).join("");

		const rows = group.standings.map((row) => {
			const team = { name: row.name, logo: (teamById(row.teamId) || {}).logo };
			const pct = row.played ? Math.round((row.won / row.played) * 100) : 0;
			const diff = row.diff > 0 ? "+" + row.diff : String(row.diff);
			return (
				"<tr>" +
					'<td><span class="pos' + (row.pos <= 3 ? " top" : "") + '">' + row.pos + "</span></td>" +
					'<td class="left"><div class="team-cell">' + logo(team, "sm") +
						'<div><span class="name">' + esc(row.name) + "</span>" +
						'<span class="sub"><span class="win-bar"><i style="width:' + pct + '%"></i></span></span></div></div></td>' +
					"<td>" + row.played + "</td><td>" + row.won + "</td><td>" + row.lost + "</td>" +
					'<td class="dim">' + row.for + "</td><td class=\"dim\">" + row.against + "</td>" +
					'<td class="' + (row.diff >= 0 ? "positive" : "negative") + '">' + diff + "</td>" +
					'<td class="pts-strong">' + row.points + "</td>" +
				"</tr>"
			);
		}).join("");

		return (
			'<div class="section-head"><h2>Clasificación</h2><span class="sub">Temporada regular</span></div>' +
			'<div class="chips" style="margin-bottom:16px">' + chips + "</div>" +
			'<div class="card"><div class="card-body tight"><div class="table-wrap"><table class="data">' +
				"<thead><tr><th>#</th><th class='left'>Equipo</th><th>J</th><th>G</th><th>P</th><th>PF</th><th>PC</th><th>DIF</th><th>PTS</th></tr></thead>" +
				"<tbody>" + rows + "</tbody></table></div></div></div>" +
			'<div class="source-note">Victoria = 2 puntos · Derrota = 1 punto</div>'
		);
	}

	function filteredPlayers() {
		const q = state.search.trim().toLowerCase();
		let list = marketPlayers().filter((p) => {
			if (state.teamFilter && p.teamId !== state.teamFilter) return false;
			if (!q) return true;
			return (p.name + " " + p.team).toLowerCase().includes(q);
		});
		const key = state.sortKey;
		list.sort((a, b) => {
			let va, vb;
			if (key === "name") {
				va = a.name.toLowerCase();
				vb = b.name.toLowerCase();
			} else {
				va = a[key] != null ? a[key] : 0;
				vb = b[key] != null ? b[key] : 0;
			}
			if (va < vb) return -1 * state.sortDir;
			if (va > vb) return 1 * state.sortDir;
			return 0;
		});
		return list;
	}

	// Avisos de cuenta/equipo antes de fichar.
	function squadNotice() {
		if (!state.user) {
			return (
				'<div class="alert">No has iniciado sesión: tu equipo <b>no se guardará en ninguna cuenta</b>, ' +
				"solo en este navegador, y no competirá en la liga. " +
				'<button class="btn btn-sm btn-primary" data-auth="signup">Crear cuenta</button> ' +
				'<button class="btn btn-sm btn-ghost" data-auth="login">Entrar</button></div>'
			);
		}
		if (!squad.id) {
			return (
				'<div class="alert">Sin equipo no puedes fichar jugadores. Crea uno primero en «Mi quinteto». ' +
				'<button class="btn btn-sm btn-primary" data-goto="quinteto">Crear equipo</button></div>'
			);
		}
		return "";
	}

	function viewJugadores() {
		const list = filteredPlayers();
		const locked = lockedTeamSet();
		const canFichar = !state.user || !!squad.id;
		const pages = Math.max(1, Math.ceil(list.length / PAGE_SIZE));
		if (state.page >= pages) state.page = 0;
		const slice = list.slice(state.page * PAGE_SIZE, state.page * PAGE_SIZE + PAGE_SIZE);

		const teamOptions = ['<option value="">Todos los equipos</option>']
			.concat(marketTeams().slice().sort((a, b) => a.name.localeCompare(b.name)).map((t) =>
				'<option value="' + t.id + '"' + (state.teamFilter === t.id ? " selected" : "") + ">" + esc(t.name) + "</option>"
			)).join("");

		const sortOpts = [
			["fp", "Puntos fantasy"],
			["avgPts", "Media de puntos"],
			["pts", "Puntos totales"],
			["t3", "Triples"],
			["price", "Precio"],
			["gp", "Partidos jugados"],
		].map(([v, label]) => '<option value="' + v + '"' + (state.sortKey === v ? " selected" : "") + ">" + label + "</option>").join("");

		const rows = slice.map((p) => {
			const team = { name: p.team, logo: (teamById(p.teamId) || {}).logo };
			const inSquad = squad.players.includes(p.id);
			const teamLocked = locked.has(p.teamId);
			const addLabel = inSquad ? "En tu equipo" : teamLocked ? "Ya está jugando" : canFichar ? "Fichar" : "Sin equipo";
			return (
				"<tr>" +
					'<td class="left"><div class="player-cell" data-player="' + esc(p.id) + '">' +
						logo(team, "sm") +
						'<div><span class="name">' + esc(p.name) + '</span>' +
						'<span class="sub">' + esc(p.team) + " · <span class='dorsal'>#" + p.dorsal + "</span></span></div></div></td>" +
					'<td>' + p.gp + "</td>" +
					'<td>' + p.pts + "</td>" +
					'<td>' + p.t3 + "</td>" +
					'<td class="num-strong">' + fmt(p.avgPts) + "</td>" +
					'<td class="pts-strong">' + fmt(p.avgFp) + "</td>" +
					'<td class="price">' + p.price + "</td>" +
					'<td><button class="btn btn-sm ' + (inSquad || !canFichar || teamLocked ? "btn-ghost" : "btn-primary") + '" data-add="' + esc(p.id) + '"' +
						(inSquad || !canFichar || teamLocked ? " disabled" : "") + ">" + addLabel + "</button></td>" +
				"</tr>"
			);
		}).join("");

		return (
			'<div class="section-head"><h2>Mercado de jugadores</h2><span class="sub">' + list.length + " jugadores</span></div>" +
			marketNotice() +
			squadNotice() +
			'<div class="toolbar">' +
				'<input class="search" id="searchInput" type="search" placeholder="Buscar jugador o equipo…" value="' + esc(state.search) + '">' +
				'<select class="search" id="teamFilter">' + teamOptions + "</select>" +
				'<select class="search" id="sortSelect">' + sortOpts + "</select>" +
			"</div>" +
			(list.length === 0
				? '<div class="empty"><div class="big">🔎</div><p>No hay jugadores que encajen con la búsqueda.</p></div>'
				: '<div class="card"><div class="card-body tight"><div class="table-wrap"><table class="data">' +
					"<thead><tr><th class='left'>Jugador</th><th>PJ</th><th>PTS</th><th>T3</th><th>Media</th><th>FP</th><th>Precio</th><th></th></tr></thead>" +
					"<tbody>" + rows + "</tbody></table></div>" +
					(list.length > PAGE_SIZE
						? '<div class="pager" style="padding:0 14px 14px"><span>Página ' + (state.page + 1) + " de " + pages + "</span>" +
							'<span><button class="btn btn-sm" data-page="-1"' + (state.page === 0 ? " disabled" : "") + ">Anterior</button> " +
							'<button class="btn btn-sm" data-page="1"' + (state.page >= pages - 1 ? " disabled" : "") + ">Siguiente</button></span></div>"
						: "") +
					"</div></div>")
		);
	}

	function createTeamForm() {
		const choices = state.data.groups.concat([{ id: ALL_GROUPS, name: "Ambos grupos" }]);
		const used = new Set(state.teams.map((t) => t.groupId));
		const target = choices.find((g) => !used.has(g.id)) || choices[0];
		const options = choices.map((g) =>
			'<option value="' + esc(g.id) + '"' + (g.id === target.id ? " selected" : "") + ">" +
			esc(groupName(g)) + (used.has(g.id) ? " (ya tienes uno)" : "") + "</option>"
		).join("");
		return (
			'<form class="team-create" id="createTeamForm">' +
				'<div class="row">' +
					'<div class="field" style="flex:1 1 190px"><label for="newTeamGroup">Grupo</label>' +
						'<select id="newTeamGroup" name="groupId">' + options + "</select></div>" +
					'<div class="field" style="flex:1 1 190px"><label for="newTeamName">Nombre (opcional)</label>' +
						'<input id="newTeamName" name="teamName" maxlength="40" placeholder="Quinteto ' + esc(groupShort(target.id)) + '"></div>' +
				"</div>" +
				'<div class="row"><button class="btn btn-primary btn-sm" type="submit">Crear equipo</button>' +
					'<button class="btn btn-sm btn-ghost" type="button" id="cancelCreate">Cancelar</button></div>' +
			"</form>"
		);
	}

	function teamBar() {
		if (!state.user) {
			return (
				'<div class="account-cta"><div><b>Sin cuenta tu equipo no se guardará</b>' +
				"<span>Ahora mismo solo vive en este navegador. Crea una cuenta para guardarlo, tener varios equipos y competir en la liga.</span></div>" +
				'<button class="btn btn-primary btn-sm" data-auth="signup">Crear cuenta</button></div>'
			);
		}

		const chips = state.teams.map((t) =>
			'<button class="chip' + (t.id === squad.id ? " active" : "") + '" data-team="' + esc(t.id) + '">' +
			esc(t.name) + ' <span class="dim">· ' + esc(groupShort(t.groupId)) + "</span></button>"
		).join("");

		return (
			'<div class="team-bar"><span class="label">Mis equipos</span>' + chips +
			'<button class="btn btn-sm" data-create-team>+ Nuevo equipo</button>' +
			(squad.id ? '<button class="btn btn-sm btn-danger" data-delete-team="' + esc(squad.id) + '">Borrar equipo</button>' : "") +
			"</div>" +
			(state.createOpen ? createTeamForm() : "")
		);
	}

	function viewQuinteto() {
		const meta = state.data.meta;
		if (state.user && !state.teams.length) {
			return (
				'<div class="section-head"><h2>Mi quinteto</h2><span class="sub">Jornada ' + meta.nextRound + " · " + esc((gamesForRound(meta.nextRound)[0] || {}).date || "") + "</span></div>" +
				teamBar() +
				'<div class="empty"><div class="big">🏀</div>' +
					"<p><b>Sin equipo no puedes fichar jugadores.</b></p>" +
					'<p class="dim" style="margin-top:6px">Crea tu primer equipo con «+ Nuevo equipo» y elige su grupo.</p></div>'
			);
		}
		const used = usedCredits();
		const remaining = meta.budget - used;
		const pct = Math.min(100, (used / meta.budget) * 100);
		const complete = squad.players.length === meta.squadSize;
		const projected = squadPoints(squad.players, squad.captain, true);

		const slots = [];
		for (let i = 0; i < meta.squadSize; i++) {
			const id = squad.players[i];
			if (!id) {
				slots.push(
					'<div class="slot" data-pick="1">' +
						'<span class="plus">+</span><span class="slot-label">Elegir jugador</span>' +
					"</div>"
				);
				continue;
			}
			const p = playerById(id);
			const team = { name: p.team, logo: (teamById(p.teamId) || {}).logo };
			const isCap = squad.captain === id;
			slots.push(
				'<div class="slot filled">' +
					'<button class="captain' + (isCap ? " on" : "") + '" data-captain="' + esc(id) + '" title="Capitán: puntúa doble">' + (isCap ? "C ★" : "C") + "</button>" +
					'<button class="remove" data-remove="' + esc(id) + '" aria-label="Quitar">&times;</button>' +
					logo(team, "lg") +
					'<span class="p-name">' + esc(p.name) + "</span>" +
					'<span class="p-team">' + esc(p.team) + "</span>" +
					'<span class="p-fp">' + fmt(roundFp(p)) + " <small>FP</small></span>" +
					'<span class="p-price">' + p.price + " créditos</span>" +
				"</div>"
			);
		}

		const cheapest = marketPlayers().slice().sort((a, b) => a.price - b.price);
		let hint = "";
		if (!complete) {
			hint = "Te faltan " + (meta.squadSize - squad.players.length) + " jugadores. Pulsa una plaza vacía para ir al mercado.";
		} else if (remaining < (cheapest[0] ? cheapest[0].price : 0)) {
			hint = "Quinteto completo. Recuerda que puedes cambiar de capitán en cualquier momento.";
		} else {
			hint = "Quinteto completo. Aún te sobran " + remaining + " créditos.";
		}

		return (
			'<div class="section-head"><h2>Mi quinteto</h2><span class="sub">Jornada ' + meta.nextRound + " · " + esc((gamesForRound(meta.nextRound)[0] || {}).date || "") + "</span></div>" +
			teamBar() +
			marketNotice() +
			'<div class="badge-line">' + (lockedTeamSet().size
				? lockedTeamSet().size + " equipos ya en juego · el resto sigue en el mercado"
				: "Mercado abierto") + "</div>" +
			'<div class="budget-bar">' +
				'<div class="budget-num">' + remaining + "<small>Créditos libres</small></div>" +
				'<div class="budget-track' + (remaining < 0 ? " over" : "") + '"><i style="width:' + pct + '%"></i></div>' +
				'<div class="budget-num">' + fmt(used, 0) + "<small>de " + meta.budget + " usados</small></div>" +
			"</div>" +
			'<div class="source-note">Mercado: ' + esc(squad.groupId ? groupShort(squad.groupId) : "todos los clubes") + "</div>" +
			'<div class="pitch"><div class="slots">' + slots.join("") + "</div></div>" +
			'<div class="alert' + (complete ? " ok" : "") + '">' + esc(hint) + "</div>" +
			'<div class="lineup-summary">' +
				'<div class="summary-box"><span>Puntos proyectados</span><b>' + fmt(projected) + "</b></div>" +
				'<div class="summary-box"><span>Media por jornada</span><b>' + fmt(squadPoints(squad.players, squad.captain, false)) + "</b></div>" +
				'<div class="summary-box"><span>Capitán</span><b style="font-size:19px">' + esc(squad.captain && playerById(squad.captain) ? playerById(squad.captain).name : "—") + "</b></div>" +
			"</div>" +
			'<div class="rules">' +
				'<span class="rule">' + meta.squadSize + " jugadores</span>" +
				'<span class="rule">Máx. <b>' + meta.maxPerClub + "</b> por club</span>" +
				'<span class="rule">Presupuesto <b>' + meta.budget + "</b></span>" +
				'<span class="rule">Capitán <b>×2</b></span>' +
			"</div>" +
			'<div class="toolbar" style="margin-top:18px">' +
				'<button class="btn btn-danger" id="clearSquad"' + (squad.players.length ? "" : " disabled") + ">Vaciar</button>" +
			"</div>"
		);
	}

	// ------------------------------------------------------------ ligas
	function resetLiga() {
		state.standings = [];
		state.ligaLoaded = false;
		state.ligaError = "";
		state.leagues = [];
		state.leagueId = null;
		state.leagueDetail = null;
		state.leagueCreateOpen = false;
		state.leagueJoinOpen = false;
		state.leagueCreateGroup = "";
	}

	async function loadLiga() {
		if (state.ligaLoading) return;
		state.ligaLoading = true;
		state.ligaError = "";
		try {
			const data = await api("/liga");
			state.standings = Array.isArray(data.standings) ? data.standings : [];
		} catch (err) {
			state.ligaError = err.message;
			state.standings = [];
		}
		if (state.user) {
			try {
				const data = await api("/leagues");
				state.leagues = Array.isArray(data.leagues) ? data.leagues : [];
				if (state.leagueId && !state.leagues.some((l) => l.id === state.leagueId)) {
					state.leagueId = null;
					state.leagueDetail = null;
				}
				if (state.leagueId) await loadLeagueDetail(state.leagueId);
			} catch (err) {
				state.leagues = [];
				toast(err.message);
			}
		}
		state.ligaLoading = false;
		state.ligaLoaded = true;
	}

	async function loadLeagueDetail(id) {
		try {
			const data = await api("/leagues/" + encodeURIComponent(id));
			state.leagueDetail = data && data.league ? data : null;
		} catch (err) {
			state.leagueDetail = null;
			toast(err.message);
		}
	}

	function refreshLiga() {
		state.ligaLoaded = false;
		return loadLiga().then(() => {
			if (state.tab === "liga") render();
		});
	}

	function ligaList() {
		return state.standings.filter((r) => !state.ligaGroup || r.groupId === state.ligaGroup);
	}

	function standingsTable(list, nextRound, emptyHtml) {
		if (!list.length) {
			return '<div class="empty"><div class="big">🏀</div>' + (emptyHtml || "<p>Todavía no hay equipos en la liga.</p>") + "</div>";
		}
		const rows = list.map((r, i) => {
			const initials = String(r.teamName || "?").split(/\s+/).slice(0, 2).map((w) => w[0]).join("");
			return (
				"<tr class='" + (r.isMine ? "is-me" : "") + "'>" +
					'<td><span class="pos' + (i < 3 ? " top" : "") + '">' + (i + 1) + "</span></td>" +
					'<td class="left"><div class="team-cell"><span class="logo sm logo-fallback">' + esc(initials) + "</span>" +
						"<div><span class='name'>" + esc(r.teamName) + (r.isMine ? " (tú)" : "") + "</span>" +
						"<span class='sub'>" + esc(r.nickname) + " · " + r.players + " jugadores" +
							(r.complete ? "" : " · incompleto") + "</span></div></div></td>" +
					"<td>" + esc(r.groupLabel) + "</td>" +
					'<td class="num-strong">' + (r.complete ? fmt(r.round) : "—") + "</td>" +
					'<td class="pts-strong">' + fmt(r.season) + "</td>" +
				"</tr>"
			);
		}).join("");
		return (
			'<div class="card"><div class="card-body tight"><div class="table-wrap"><table class="data">' +
				"<thead><tr><th>#</th><th class='left'>Equipo</th><th>Grupo</th><th>Proy. J" + nextRound + "</th><th>Media total</th></tr></thead>" +
				"<tbody>" + rows + "</tbody></table></div></div></div>"
		);
	}

	function leagueForms() {
		if (!state.user) return "";
		const teamOption = (list) =>
			['<option value="">Sin equipo</option>'].concat(
				list.map((t, i) =>
					'<option value="' + esc(t.id) + '"' + (i === 0 ? " selected" : "") + ">" +
					esc(t.name) + " · " + esc(groupShort(t.groupId)) + "</option>"
				)
			).join("");
		if (state.leagueCreateOpen) {
			const choices = state.data.groups.concat([{ id: ALL_GROUPS, name: "Ambos grupos" }]);
			const groupId = state.leagueCreateGroup || ALL_GROUPS;
			const groupOptions = choices.map((g) =>
				'<option value="' + esc(g.id) + '"' + (g.id === groupId ? " selected" : "") + ">" + esc(groupName(g)) + "</option>"
			).join("");
			const myTeams = state.teams.filter((t) => groupId === ALL_GROUPS || t.groupId === groupId);
			return (
				'<form class="team-create" id="leagueCreateForm">' +
					'<div class="row">' +
						'<div class="field" style="flex:1 1 200px"><label for="leagueName">Nombre de la liga privada</label>' +
							'<input id="leagueName" name="name" minlength="3" maxlength="40" required placeholder="Ej. Los del barrio"></div>' +
						'<div class="field" style="flex:1 1 140px"><label for="leagueGroupSelect">Grupo</label>' +
							'<select id="leagueGroupSelect" name="groupId">' + groupOptions + "</select></div>" +
						'<div class="field" style="flex:1 1 190px"><label for="leagueTeamCreate">Tu equipo</label>' +
							'<select id="leagueTeamCreate" name="teamId">' + teamOption(myTeams) + "</select></div>" +
					"</div>" +
					'<div class="row"><button class="btn btn-primary btn-sm" type="submit">Crear liga</button>' +
						'<button class="btn btn-sm btn-ghost" type="button" data-league-cancel>Cancelar</button></div>' +
				"</form>"
			);
		}
		if (state.leagueJoinOpen) {
			return (
				'<form class="team-create" id="leagueJoinForm">' +
					'<div class="row">' +
						'<div class="field" style="flex:1 1 170px"><label for="leagueCode">Código de invitación</label>' +
							'<input id="leagueCode" name="code" maxlength="10" required placeholder="Ej. 7KQ2M9" style="text-transform:uppercase"></div>' +
						'<div class="field" style="flex:1 1 220px"><label for="leagueTeamJoin">Tu equipo</label>' +
							'<select id="leagueTeamJoin" name="teamId">' + teamOption(state.teams) + "</select></div>" +
					"</div>" +
					'<div class="row"><button class="btn btn-primary btn-sm" type="submit">Unirme</button>' +
						'<button class="btn btn-sm btn-ghost" type="button" data-league-cancel>Cancelar</button></div>' +
				"</form>"
			);
		}
		return "";
	}

	function leagueLeaderboard() {
		const detail = state.leagueDetail;
		if (!detail || !detail.league || detail.league.id !== state.leagueId) {
			return '<div class="empty"><div class="big">🏀</div><p>Cargando la liga…</p></div>';
		}
		const item = detail.league;
		const standings = Array.isArray(detail.standings) ? detail.standings : [];
		const myPos = standings.findIndex((r) => r.isMine) + 1;
		const leagueGroup = item.groupId || ALL_GROUPS;
		const myTeams = state.teams.filter((t) => leagueGroup === ALL_GROUPS || t.groupId === leagueGroup);
		const teamPicker = myTeams.length
			? '<div class="team-bar"><span class="label">Tu equipo aquí</span>' +
				'<select class="search" id="leagueTeamSelect" style="min-width:220px">' +
					'<option value=""' + (detail.myTeamId ? "" : " selected") + ">Sin equipo</option>" +
					myTeams.map((t) =>
						'<option value="' + esc(t.id) + '"' + (t.id === detail.myTeamId ? " selected" : "") + ">" +
						esc(t.name) + " · " + esc(groupShort(t.groupId)) + "</option>"
					).join("") +
				"</select></div>"
			: '<div class="source-note">Necesitas un equipo' +
				(leagueGroup === ALL_GROUPS ? "" : " del " + esc(groupShort(leagueGroup))) +
				" para competir en esta liga. Créalo en «Mi quinteto».</div>";
		const actions =
			'<div class="toolbar" style="margin-top:14px">' +
				'<button class="btn btn-sm" data-copy="' + esc(item.code) + '">Copiar código ' + esc(item.code) + "</button>" +
				(item.isOwner
					? '<button class="btn btn-sm btn-danger" data-league-delete="' + esc(item.id) + '">Borrar liga</button>'
					: '<button class="btn btn-sm btn-ghost" data-league-leave="' + esc(item.id) + '">Salir de la liga</button>') +
			"</div>";
		return (
			'<div class="section-head"><h2>' + esc(item.name) + '</h2><span class="sub">' +
				esc(item.groupLabel) + " · " + item.members + (item.members === 1 ? " miembro" : " miembros") +
				" · Código " + esc(item.code) + "</span></div>" +
			teamPicker +
			actions +
			standingsTable(standings, state.data.meta.nextRound,
				"<p>Ningún miembro tiene equipo todavía. Crea uno en «Mi quinteto» y aparecerá aquí.</p>") +
			(standings.length
				? '<div class="alert' + (myPos > 0 && myPos <= 3 ? " ok" : "") + '">' +
					(myPos > 0
						? "Vas " + myPos + "º de " + standings.length + " con " + fmt(standings[myPos - 1].season) + " puntos de media."
						: state.teams.length
							? "Elige tu equipo arriba para entrar en la clasificación."
							: "Crea un equipo para aparecer en esta liga privada.") +
					"</div>"
				: "")
		);
	}

	function teamRosterTable() {
		if (squad.players.length === 0) {
			return '<div class="empty"><div class="big">🏀</div><p>Todavía no has fichado a nadie.</p>' +
				'<button class="btn btn-primary" data-goto="jugadores" style="margin-top:10px">Ir al mercado</button></div>';
		}
		return (
			'<div class="card"><div class="card-body tight"><div class="table-wrap"><table class="data">' +
				"<thead><tr><th class='left'>Jugador</th><th>PJ</th><th>Media</th><th>Última</th><th>Precio</th></tr></thead><tbody>" +
				squad.players.map((id) => {
					const p = playerById(id);
					if (!p) return "";
					const team = { name: p.team, logo: (teamById(p.teamId) || {}).logo };
					const lastLog = p.log && p.log.length ? p.log[p.log.length - 1] : null;
					return "<tr>" +
						'<td class="left"><div class="player-cell" data-player="' + esc(p.id) + '">' + logo(team, "sm") +
							"<div><span class='name'>" + esc(p.name) + (squad.captain === id ? " <span class='dim'>(C)</span>" : "") + "</span>" +
							"<span class='sub'>" + esc(p.team) + "</span></div></div></td>" +
						"<td>" + p.gp + "</td>" +
						'<td class="pts-strong">' + fmt(p.avgFp) + "</td>" +
						"<td>" + (lastLog ? fmt(lastLog.fp) : "—") + "</td>" +
						'<td class="price">' + p.price + "</td></tr>";
				}).join("") +
				"</tbody></table></div></div></div>"
		);
	}

	function viewLiga() {
		const meta = state.data.meta;
		if (!state.ligaLoaded && !state.ligaLoading) {
			loadLiga().then(() => {
				if (state.tab === "liga") render();
			});
		}

		const groupChips = [["", "Todos"]].concat(state.data.groups.map((g) => [g.id, groupName(g)]))
			.map(([id, label]) =>
				'<button class="chip' + (state.ligaGroup === id ? " active" : "") + '" data-liga-group="' + esc(id) + '">' + esc(label) + "</button>"
			).join("");

		const leagueChips = state.user
			? '<div class="chips" style="margin:4px 0 12px">' +
				'<button class="chip' + (!state.leagueId ? " active" : "") + '" data-league="general">Liga general</button>' +
				state.leagues.map((l) =>
					'<button class="chip' + (state.leagueId === l.id ? " active" : "") + '" data-league="' + esc(l.id) + '">' + esc(l.name) + "</button>"
				).join("") +
				'<button class="btn btn-sm" data-league-create>+ Crear liga privada</button>' +
				'<button class="btn btn-sm btn-ghost" data-league-join>Unirme con código</button>' +
			"</div>"
			: "";

		const list = state.leagueId ? [] : ligaList();
		const myPos = list.findIndex((r) => r.isMine) + 1;
		const emptyStandings = state.user
			? "<p>Todavía no hay ningún equipo real. El tuyo puede ser el primero.</p>"
			: "<p>Todavía no hay equipos reales en la liga. Crea tu cuenta y sé el primero.</p>" +
				'<button class="btn btn-primary" data-auth="signup" style="margin-top:10px">Crear cuenta</button>';

		return (
			'<div class="section-head"><h2>Ligas</h2><span class="sub">Equipos reales · Jornada ' + meta.nextRound + "</span></div>" +
			(state.user
				? '<div class="source-note">Juega solo o crea una liga privada y comparte el código con tus amigos. En las clasificaciones solo aparece tu apodo, nunca tu email.</div>'
				: '<div class="account-cta"><div><b>Juega con tus amigos</b>' +
					"<span>Crea una cuenta para tener tu equipo en la liga y montar ligas privadas con código de invitación.</span></div>" +
					'<button class="btn btn-primary btn-sm" data-auth="signup">Crear cuenta</button></div>') +
			leagueChips +
			leagueForms() +
			(state.ligaError ? '<div class="alert">' + esc(state.ligaError) + "</div>" : "") +
			(state.leagueId
				? leagueLeaderboard()
				: '<div class="chips" style="margin:4px 0 14px">' + groupChips + "</div>" +
					standingsTable(list, meta.nextRound, emptyStandings) +
					(list.length
						? '<div class="alert' + (myPos > 0 && myPos <= 3 ? " ok" : "") + '">' +
							(myPos > 0
								? "Vas " + myPos + "º de " + list.length + " con " + fmt(list[myPos - 1].season) + " puntos de media."
								: "Completa tu quinteto para entrar en la clasificación.") +
							"</div>"
						: "")) +
			'<div class="section-head"><h2>Tu plantilla</h2><span class="sub">Precio y rendimiento</span></div>' +
			teamRosterTable()
		);
	}

	async function createLeague(name, groupId, teamId) {
		try {
			const data = await api("/leagues", {
				method: "POST",
				body: JSON.stringify({ name, groupId, teamId: teamId || null }),
			});
			state.leagueCreateOpen = false;
			state.leagueCreateGroup = "";
			state.leagueId = data.league.id;
			state.leagueDetail = null;
			toast("Liga creada. Comparte el código " + data.league.code);
			await refreshLiga();
		} catch (err) {
			toast(err.message);
		}
	}

	async function joinLeague(code, teamId) {
		try {
			const data = await api("/leagues/join", {
				method: "POST",
				body: JSON.stringify({ code, teamId: teamId || null }),
			});
			state.leagueJoinOpen = false;
			state.leagueId = data.league.id;
			state.leagueDetail = null;
			toast("Te has unido a " + data.league.name);
			await refreshLiga();
		} catch (err) {
			toast(err.message);
		}
	}

	async function setLeagueTeam(leagueId, teamId) {
		if (!leagueId) return;

		try {
			await api("/leagues/" + encodeURIComponent(leagueId), {
				method: "PATCH",
				body: JSON.stringify({ teamId: teamId || null }),
			});
			toast(teamId ? "Equipo actualizado en la liga" : "Sin equipo en esta liga");
			await refreshLiga();
		} catch (err) {
			toast(err.message);
		}
	}

	async function leaveLeague(id) {
		if (!window.confirm("¿Salir de esta liga privada?")) return;
		try {
			await api("/leagues/" + encodeURIComponent(id), { method: "POST" });
			state.leagueId = null;
			state.leagueDetail = null;
			toast("Has salido de la liga");
			await refreshLiga();
		} catch (err) {
			toast(err.message);
		}
	}

	async function deleteLeague(id) {
		if (!window.confirm("¿Borrar esta liga privada para todos sus miembros?")) return;
		try {
			await api("/leagues/" + encodeURIComponent(id), { method: "DELETE" });
			state.leagueId = null;
			state.leagueDetail = null;
			toast("Liga borrada");
			await refreshLiga();
		} catch (err) {
			toast(err.message);
		}
	}

	function copyCode(code) {
		if (!navigator.clipboard) return toast("Código: " + code);
		navigator.clipboard.writeText(code).then(
			() => toast("Código " + code + " copiado"),
			() => toast("Código: " + code),
		);
	}

	// ------------------------------------------------------------ apodo
	function openNickname() {
		if (!state.user) return openAuth("login");
		$("#modalBody").innerHTML =
			'<div class="auth-head"><h2 id="modalName">Tu apodo</h2>' +
				"<p>Es el nombre que verán los demás en las clasificaciones. Tu email nunca aparece.</p></div>" +
			'<form class="auth-form" id="nicknameForm">' +
				'<div class="field"><label for="nickInput">Apodo</label>' +
					'<input id="nickInput" name="nickname" minlength="3" maxlength="20" required autocomplete="nickname" value="' + esc(state.user.nickname || "") + '"></div>' +
				'<div class="form-error" id="nickError"></div>' +
				'<button class="btn btn-primary" type="submit">Guardar apodo</button>' +
			"</form>";
		$("#playerModal").classList.add("open");
		$("#playerModal").setAttribute("aria-hidden", "false");
		const input = $("#nickInput");
		if (input) {
			input.focus();
			input.select();
		}
	}

	async function saveNickname(value) {
		try {
			const data = await api("/me", { method: "PATCH", body: JSON.stringify({ nickname: value }) });
			state.user = data.user || state.user;
			closeModal();
			state.ligaLoaded = false;
			render();
			toast("Apodo actualizado");
		} catch (err) {
			const el = $("#nickError");
			if (el) el.textContent = err.message;
		}
	}

	// ------------------------------------------------------------ modal
	function openPlayer(id) {
		const p = playerById(id);
		if (!p) return;
		const team = { name: p.team, logo: (teamById(p.teamId) || {}).logo };
		const inSquad = squad.players.includes(id);
		const logs = (p.log || []).slice().sort((a, b) => a.round - b.round);
		const maxFp = Math.max.apply(null, logs.map((l) => l.fp).concat([1]));
		const bars = logs.map((l) =>
			'<div class="log-bar" title="J' + l.round + ": " + fmt(l.fp) + ' FP">' +
				'<i style="height:' + Math.max(4, (l.fp / maxFp) * 100) + '%"></i>' +
				"<span>J" + l.round + "</span></div>"
		).join("");

		$("#modalBody").innerHTML =
			'<div class="player-hero">' + logo(team, "lg") +
				"<div><h2 id='modalName'>" + esc(p.name) + "</h2>" +
				'<div class="sub">' + esc(p.team) + " · dorsal #" + p.dorsal + " · " + p.price + " créditos</div></div></div>" +
			'<div class="stat-grid">' +
				"<div><span>Partidos</span><b>" + p.gp + "</b></div>" +
				"<div><span>Puntos</span><b>" + p.pts + "</b></div>" +
				"<div><span>Media</span><b>" + fmt(p.avgPts) + "</b></div>" +
				"<div><span>FP media</span><b>" + fmt(p.avgFp) + "</b></div>" +
				"<div><span>Triples</span><b>" + p.t3 + "</b></div>" +
				"<div><span>Tiros libres</span><b>" + p.tlMade + "/" + p.tlAtt + "</b></div>" +
				"<div><span>Faltas</span><b>" + p.fouls + "</b></div>" +
				"<div><span>FP total</span><b>" + fmt(p.fp) + "</b></div>" +
			"</div>" +
			'<h3 style="font-size:18px;margin-top:8px">Puntos fantasy por jornada</h3>' +
			'<div class="log-chart">' + (bars || '<span class="dim">Sin partidos registrados</span>') + "</div>" +
			'<div class="toolbar" style="margin-top:18px">' +
				(inSquad
					? '<button class="btn btn-danger" data-remove="' + esc(id) + '">Quitar del quinteto</button>'
					: isPlayerLocked(id)
						? '<button class="btn btn-ghost" disabled title="Su equipo ya está jugando">Equipo en juego</button>'
						: state.user && !squad.id
							? '<button class="btn btn-ghost" disabled title="Crea un equipo antes de fichar">Sin equipo</button>'
							: '<button class="btn btn-primary" data-add="' + esc(id) + '">Fichar por ' + p.price + " créditos</button>") +
				'<button class="btn btn-ghost" data-close>Cerrar</button>' +
			"</div>";

		$("#playerModal").classList.add("open");
		$("#playerModal").setAttribute("aria-hidden", "false");
	}

	function closeModal() {
		$("#playerModal").classList.remove("open");
		$("#playerModal").setAttribute("aria-hidden", "true");
	}

	// ------------------------------------------------------------ rendering
	function render() {
		if (!state.data) return;
		renderAccount();
		$$(".tab").forEach((t) => t.classList.toggle("active", t.dataset.tab === state.tab));
		const view = $("#view");
		view.innerHTML =
			state.tab === "clasificacion" ? viewClasificacion() :
			state.tab === "jugadores" ? viewJugadores() :
			state.tab === "quinteto" ? viewQuinteto() :
			state.tab === "liga" ? viewLiga() :
			state.tab === "live" ? viewLive() :
			viewJornada();
		startCountdown();
		startLiveTimer();
	}

	function go(tab) {
		state.tab = tab;
		state.page = 0;
		if (location.hash !== "#" + tab) history.replaceState(null, "", "#" + tab);
		render();
		window.scrollTo({ top: 0, behavior: "auto" });
	}

	// ------------------------------------------------------------ events
	function bind() {
		document.addEventListener("click", (e) => {
			const tab = e.target.closest(".tab");
			if (tab) return go(tab.dataset.tab);

			if (e.target.closest("[data-live-refresh]")) {
				loadLive(false).then(() => {
					if (state.tab === "live") render();
				});
				return;
			}

			const goto = e.target.closest("[data-goto]");
			if (goto) return go(goto.dataset.goto);

			const groupChip = e.target.closest("[data-group]");
			if (groupChip) {
				state.group = groupChip.dataset.group;
				return render();
			}

			const add = e.target.closest("[data-add]");
			if (add) {
				addPlayer(add.dataset.add);
				if ($("#playerModal").classList.contains("open")) closeModal();
				return;
			}

			const remove = e.target.closest("[data-remove]");
			if (remove) {
				removePlayer(remove.dataset.remove);
				if ($("#playerModal").classList.contains("open")) closeModal();
				return;
			}

			const cap = e.target.closest("[data-captain]");
			if (cap) return toggleCaptain(cap.dataset.captain);

			const pick = e.target.closest("[data-pick]");
			if (pick) return go("jugadores");

			const page = e.target.closest("[data-page]");
			if (page) {
				state.page = Math.max(0, state.page + Number(page.dataset.page));
				return render();
			}

			const player = e.target.closest("[data-player]");
			if (player) return openPlayer(player.dataset.player);

			if (e.target.closest("[data-close]")) return closeModal();

			const auth = e.target.closest("[data-auth]");
			if (auth) return openAuth(auth.dataset.auth);

			const teamChip = e.target.closest("[data-team]");
			if (teamChip) return selectTeam(teamChip.dataset.team);

			const ligaGroup = e.target.closest("[data-liga-group]");
			if (ligaGroup) {
				state.ligaGroup = ligaGroup.dataset.ligaGroup;
				return render();
			}

			const leagueChip = e.target.closest("[data-league]");
			if (leagueChip) {
				const id = leagueChip.dataset.league;
				state.leagueId = id === "general" ? null : id;
				state.leagueDetail = null;
				state.leagueCreateOpen = false;
				state.leagueJoinOpen = false;
				if (state.leagueId) loadLeagueDetail(state.leagueId).then(render);
				return render();
			}

			if (e.target.closest("[data-league-create]")) {
				state.leagueCreateOpen = !state.leagueCreateOpen;
				state.leagueJoinOpen = false;
				state.leagueCreateGroup = "";
				return render();
			}

			if (e.target.closest("[data-league-join]")) {
				state.leagueJoinOpen = !state.leagueJoinOpen;
				state.leagueCreateOpen = false;
				return render();
			}

			if (e.target.closest("[data-league-cancel]")) {
				state.leagueCreateOpen = false;
				state.leagueJoinOpen = false;
				return render();
			}

			const leagueLeave = e.target.closest("[data-league-leave]");
			if (leagueLeave) return leaveLeague(leagueLeave.dataset.leagueLeave);

			const leagueDelete = e.target.closest("[data-league-delete]");
			if (leagueDelete) return deleteLeague(leagueDelete.dataset.leagueDelete);

			const copy = e.target.closest("[data-copy]");
			if (copy) return copyCode(copy.dataset.copy);

			if (e.target.closest("#nickBtn")) return openNickname();

			if (e.target.closest("[data-create-team]")) {
				state.createOpen = !state.createOpen;
				return render();
			}

			const deleteTeamBtn = e.target.closest("[data-delete-team]");
			if (deleteTeamBtn) return removeTeam(deleteTeamBtn.dataset.deleteTeam);

			if (e.target.closest("#logoutBtn")) return logout();

			if (e.target.closest("#cancelCreate")) {
				state.createOpen = false;
				return render();
			}

			if (e.target.closest("#clearSquad")) {
				squad.players = [];
				squad.captain = null;
				saveSquad();
				updateSquadBadge();
				return render();
			}
		});

		document.addEventListener("input", (e) => {
			if (e.target.id === "searchInput") {
				state.search = e.target.value;
				state.page = 0;
				const pos = e.target.selectionStart;
				render();
				const input = $("#searchInput");
				if (input) {
					input.focus();
					input.setSelectionRange(pos, pos);
				}
			}
		});

		document.addEventListener("change", (e) => {
			if (e.target.id === "teamFilter") {
				state.teamFilter = e.target.value;
				state.page = 0;
				render();
			}
			if (e.target.id === "leagueGroupSelect") {
				state.leagueCreateGroup = e.target.value;
				return render();
			}
			if (e.target.id === "leagueTeamSelect") {
				setLeagueTeam(state.leagueId, e.target.value);
				return;
			}
			if (e.target.id === "sortSelect") {
				state.sortKey = e.target.value;
				state.sortDir = e.target.value === "name" ? 1 : -1;
				state.page = 0;
				render();
			}
		});

		document.addEventListener("keydown", (e) => {
			if (e.key === "Escape") closeModal();
		});

		document.addEventListener("submit", (e) => {
			if (e.target.id === "authForm") {
				e.preventDefault();
				submitAuth(e.target);
				return;
			}
			if (e.target.id === "createTeamForm") {
				e.preventDefault();
				const form = new FormData(e.target);
				createTeam(String(form.get("groupId") || ""), String(form.get("teamName") || ""))
					.catch((err) => toast(err.message));
			}
			if (e.target.id === "leagueCreateForm") {
				e.preventDefault();
				const form = new FormData(e.target);
				createLeague(
					String(form.get("name") || ""),
					String(form.get("groupId") || ""),
					String(form.get("teamId") || ""),
				);
			}
			if (e.target.id === "leagueJoinForm") {
				e.preventDefault();
				const form = new FormData(e.target);
				joinLeague(String(form.get("code") || ""), String(form.get("teamId") || ""));
			}
			if (e.target.id === "nicknameForm") {
				e.preventDefault();
				saveNickname(String(new FormData(e.target).get("nickname") || ""));
			}
		});

		window.addEventListener("hashchange", () => {
			const tab = location.hash.replace("#", "");
			if (["jornada", "live", "clasificacion", "jugadores", "quinteto", "liga"].includes(tab)) {
				state.tab = tab;
				render();
			}
		});
	}

	// ------------------------------------------------------------ boot
	function init() {
		const hash = location.hash.replace("#", "");
		if (["jornada", "live", "clasificacion", "jugadores", "quinteto", "liga"].includes(hash)) {
			state.tab = hash;
		}

		fetch(DATA_URL)
			.then((r) => {
				if (!r.ok) throw new Error("HTTP " + r.status);
				return r.json();
			})
			.then(async (data) => {
				state.data = data;
				state.group = data.groups[0].id;
				loadGuestSquad();
				const logged = await restoreSession();
				if (!logged) squad = cloneSquad(guestSquad);
				updateSquadBadge();
				const date = new Date(data.meta.generatedAt);
				$("#updatedAt").textContent = date.toLocaleDateString("es-ES", {
					day: "2-digit", month: "long", year: "numeric",
				});
				bind();
				render();
			})
			.catch((err) => {
				console.error(err);
				$("#view").innerHTML =
					'<div class="empty" style="padding:80px 20px"><div class="big">⚠️</div>' +
					"<h2>No se pudieron cargar los datos</h2>" +
					"<p>Comprueba que <code>data/league.json</code> existe y sirve el sitio por HTTP.</p></div>";
			});
	}

	init();
})();
