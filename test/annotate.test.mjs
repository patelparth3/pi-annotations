// Headless tests for the annotate overlay state machine and payload format.
// Run: npm test
import { createJiti } from "jiti";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const jiti = createJiti(import.meta.url);
const { AnnotateOverlay, formatAnnotations } = await jiti.import(
	join(here, "../annotate.ts"),
);
const { visibleWidth } = await jiti.import("@earendil-works/pi-tui");

const theme = { fg: (_c, s) => s, bg: (_c, s) => s, bold: (s) => s };
const tui = { terminal: { rows: 30, columns: 80 }, requestRender: () => {} };

const MESSAGE = [
	"Phase 0 - Preserve current staging-only state",
	"",
	"Before the reset completes, use the existing staging_dump.dump as the source of truth for:",
	"",
	"1. ACC org configuration",
	"   - Captured: ACC branding, settings JSON, domains, feature flags.",
	"2. Tracker migration helper tables",
	"   - Extract from the same dump, not live staging.",
	"",
	"Phase 1 - Bring the new staging instance online safely",
].join("\n");

let failures = 0;
function assert(cond, label) {
	if (cond) console.log(`ok   - ${label}`);
	else {
		failures++;
		console.error(`FAIL - ${label}`);
	}
}

function type(c, text) {
	for (const ch of text) c.handleInput(ch);
}

const SEND_KITTY = "\x1b[13;2u"; // shift+enter

// --- Span select, note, send via shift+enter; compact payload format ---
{
	let result;
	const c = new AnnotateOverlay(tui, theme, MESSAGE, (r) => (result = r));

	let lines = c.render(80);
	assert(lines.length > 5, "renders chrome + body");
	assert(lines.every((l) => visibleWidth(l) <= 80), "lines within width 80");
	assert(
		lines.every(
			(l) =>
				l.startsWith("┏") ||
				l.startsWith("┗") ||
				(l.startsWith("┃") && l.endsWith("┃")),
		),
		"every line framed by the box border",
	);

	for (let i = 0; i < 5; i++) c.handleInput("j");
	c.handleInput("v");
	c.handleInput("j");
	lines = c.render(80);
	assert(lines.some((l) => l.startsWith("┃>")), "cursor marked in span mode");
	c.handleInput("s"); // vim-style confirm
	type(c, "check dump freshness");
	c.handleInput("\r");

	lines = c.render(80);
	assert(lines.some((l) => l.includes("1 note")), "counter shows 1 note");
	assert(
		lines.some((l) => l.startsWith("┃1") && l.includes("Captured")),
		"badge 1 on annotated line",
	);

	c.handleInput("G"); // last line
	c.handleInput("i"); // note on last line
	type(c, "rename this phase");
	c.handleInput("\r");

	c.handleInput(SEND_KITTY);
	assert(Array.isArray(result) && result.length === 2, "shift+enter sends batch");
	assert(
		result[0].start === 5 && result[0].end === 6,
		"first annotation spans lines 5-6",
	);
	assert(result[1].start === 9 && result[1].end === 9, "second on line 9");

	const msg = formatAnnotations(result, MESSAGE);
	assert(msg.includes(">    - Captured: ACC branding"), "quote line 5 verbatim");
	assert(
		msg.includes("> 2. Tracker migration helper tables"),
		"quote line 6 verbatim",
	);
	assert(msg.includes("Note: check dump freshness"), "note 1 present");
	assert(msg.includes("> Phase 1 - Bring the new staging"), "quote line 9 verbatim");
	assert(msg.includes("[1]") && msg.includes("[2]"), "numbered comments");
	assert(
		!msg.includes("You wrote") && !msg.includes("My note"),
		"old scaffolding gone",
	);
	assert(
		msg.includes("Address each by number"),
		"header instructs numbered replies",
	);
	assert(!msg.includes("truncated"), "no truncation clause for short quotes");
}

// --- Send via S fallback ---
{
	let result;
	const c = new AnnotateOverlay(tui, theme, MESSAGE, (r) => (result = r));
	c.handleInput("i");
	type(c, "via S");
	c.handleInput("\r");
	c.handleInput("S");
	assert(
		Array.isArray(result) && result.length === 1 && result[0].note === "via S",
		"S sends as fallback",
	);
}

// --- Quote truncation for long spans ---
{
	let result;
	const c = new AnnotateOverlay(tui, theme, MESSAGE, (r) => (result = r));
	c.handleInput("j");
	c.handleInput("j"); // line 2
	c.handleInput("v");
	for (let i = 0; i < 5; i++) c.handleInput("j"); // extend to line 7
	c.handleInput("s");
	type(c, "this whole section");
	c.handleInput("\r");
	c.handleInput("S");
	const msg = formatAnnotations(result, MESSAGE);
	assert(msg.includes("> …"), "ellipsis row in truncated quote");
	assert(
		msg.includes(">    - Extract from the same dump, not live staging."),
		"last line kept as trailing anchor",
	);
	assert(
		!msg.includes("1. ACC org configuration"),
		"middle lines dropped from quote",
	);
	assert(msg.includes("truncated with …"), "header notes truncation");
}

// --- esc closes with draft state; reopening with draft restores it ---
{
	let result;
	const c = new AnnotateOverlay(tui, theme, MESSAGE, (r) => (result = r));
	c.handleInput("j");
	c.handleInput("j");
	c.handleInput("j");
	c.handleInput("i");
	type(c, "draft me");
	c.handleInput("\r");
	c.handleInput("\x1b"); // close without sending
	assert(result === null, "esc closes without sending");

	const draft = c.getDraftState();
	assert(
		draft.annotations.length === 1 && draft.cursor === 3,
		"draft state captures annotations and cursor",
	);

	let result2;
	const c2 = new AnnotateOverlay(
		tui,
		theme,
		MESSAGE,
		(r) => (result2 = r),
		draft,
	);
	const lines = c2.render(80);
	assert(
		lines.some((l) => l.startsWith("┃1")),
		"reopened overlay shows restored badge",
	);
	assert(
		lines.some((l) => l.startsWith("┃1>")),
		"cursor restored to line 3 alongside its badge",
	);
	c2.handleInput("S");
	assert(
		Array.isArray(result2) &&
			result2.length === 1 &&
			result2[0].note === "draft me",
		"restored draft sends intact",
	);
}

// --- C clears all annotations ---
{
	let result;
	const c = new AnnotateOverlay(tui, theme, MESSAGE, (r) => (result = r));
	c.handleInput("i");
	type(c, "one");
	c.handleInput("\r");
	c.handleInput("j");
	c.handleInput("i");
	type(c, "two");
	c.handleInput("\r");
	c.handleInput("C");
	let lines = c.render(80);
	assert(lines.some((l) => l.includes("cleared 2")), "clear-all hint shown");
	c.handleInput("S"); // nothing left -> hint, stays open
	assert(result === undefined, "nothing to send after clear-all");
}

// --- x deletes under cursor; hint on bare line ---
{
	let result;
	const c = new AnnotateOverlay(tui, theme, MESSAGE, (r) => (result = r));
	c.handleInput("x");
	let lines = c.render(80);
	assert(
		lines.some((l) => l.includes("no annotation on this line")),
		"x on bare line shows hint",
	);
	c.handleInput("i");
	type(c, "first");
	c.handleInput("\r");
	c.handleInput("j");
	c.handleInput("j");
	c.handleInput("i");
	type(c, "second");
	c.handleInput("\r");
	c.handleInput("x"); // cursor is on "second"
	c.handleInput("S");
	assert(
		result.length === 1 && result[0].note === "first",
		"x deletes annotation under cursor",
	);
}

// --- Edit flow: prefill, save, empty-deletes, esc-keeps ---
{
	let result;
	const c = new AnnotateOverlay(tui, theme, MESSAGE, (r) => (result = r));
	c.handleInput("i");
	type(c, "original");
	c.handleInput("\r");
	c.handleInput("i"); // edit
	let lines = c.render(80);
	assert(lines.some((l) => l.includes("edit note for line 1:")), "edit label");
	assert(lines.some((l) => l.includes("original")), "prefilled note");
	c.handleInput("\x15"); // ctrl+u clear
	type(c, "updated");
	c.handleInput("\r");
	c.handleInput("S");
	assert(result.length === 1 && result[0].note === "updated", "edit saves in place");
}

{
	let result;
	const c = new AnnotateOverlay(tui, theme, MESSAGE, (r) => (result = r));
	c.handleInput("i");
	type(c, "temp");
	c.handleInput("\r");
	c.handleInput("i");
	c.handleInput("\x15");
	c.handleInput("\r"); // save empty
	c.handleInput("S");
	assert(result === undefined, "saving emptied edit deletes annotation");
}

{
	let result;
	const c = new AnnotateOverlay(tui, theme, MESSAGE, (r) => (result = r));
	c.handleInput("i");
	type(c, "keep");
	c.handleInput("\r");
	c.handleInput("i");
	type(c, "junk");
	c.handleInput("\x1b"); // abort edit
	c.handleInput("S");
	assert(
		result.length === 1 && result[0].note === "keep",
		"esc during edit keeps original",
	);
}

// --- Empty-send hint; esc with zero annotations closes ---
{
	let result;
	const c = new AnnotateOverlay(tui, theme, MESSAGE, (r) => (result = r));
	c.handleInput("S");
	assert(result === undefined, "empty send does not close");
	const lines = c.render(80);
	assert(lines.some((l) => l.includes("no annotations yet")), "empty-send hint");
	c.handleInput("\x1b");
	assert(result === null, "esc with no annotations closes");
}

// --- Narrow width stays within bounds ---
{
	const c = new AnnotateOverlay(tui, theme, MESSAGE, () => {});
	const lines = c.render(30);
	assert(lines.every((l) => visibleWidth(l) <= 30), "lines within width 30");
}

if (failures > 0) {
	console.error(`\n${failures} failure(s)`);
	process.exit(1);
}
console.log("\nall scenarios passed");
