/**
 * SVG path data helpers. A path layer stores its data in a 0..1000 box; the renderer (and the SVG preview) draw it
 * in pixel space: scalePath(normalizePathData(d), width / 1000, height / 1000). No arcs (see PATH_DATA in document.ts).
 */

// Arguments per command; H and V take one number, which is an x or a y.
const ARGS: Record<string, number> = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, Z: 0 };
const TOKEN = /([MmLlHhVvCcSsQqTtZz])|([-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?)/g;

type Segment = { cmd: string; args: number[] };

// Whole segments with an explicit command each: an implicit repeat becomes its own segment (after M/m it is L/l).
// A trailing group of numbers shorter than the command needs is dropped.
function parse(d: string): Segment[] {
  const out: Segment[] = [];
  let cmd = "";
  let nums: number[] = [];
  const flush = () => {
    const need = ARGS[cmd.toUpperCase()];
    if (need === undefined) return;
    if (need === 0) {
      out.push({ cmd, args: [] });
    } else {
      let c = cmd;
      for (let i = 0; i + need <= nums.length; i += need) {
        out.push({ cmd: c, args: nums.slice(i, i + need) });
        c = c === "M" ? "L" : c === "m" ? "l" : c;
      }
    }
  };
  for (const m of d.matchAll(TOKEN)) {
    if (m[1]) {
      flush();
      cmd = m[1];
      nums = [];
      if (ARGS[cmd.toUpperCase()] === 0) {
        out.push({ cmd, args: [] });
        cmd = "";
      }
    } else if (cmd) nums.push(Number(m[2]));
  }
  flush();
  return out;
}

// Six decimals are far below a pixel at any size the editor allows; String() of a small value would otherwise print "1e-7".
const num = (n: number): string => String(Math.round(n * 1e6) / 1e6);

const write = (segments: Segment[]): string => segments.map((s) => (s.args.length ? `${s.cmd} ${s.args.map(num).join(" ")}` : s.cmd)).join(" ");

/** The same path with one explicit command per segment and plain numbers: implicit repeats expanded, "1.5.5" and "1-2" split. */
export const normalizePathData = (d: string): string => write(parse(d));

/**
 * Scales path data by (sx, sy). Relative commands scale the same way as absolute ones (the map is linear), H/h by sx and V/v by sy.
 * Returns the normalized form. Not a general transform: no rotation or skew.
 */
export function scalePath(d: string, sx: number, sy: number): string {
  const x = Number.isFinite(sx) ? sx : 1;
  const y = Number.isFinite(sy) ? sy : 1;
  return write(
    parse(d).map(({ cmd, args }) => {
      const k = cmd.toUpperCase();
      return { cmd, args: args.map((v, i) => (k === "H" ? v * x : k === "V" ? v * y : i % 2 === 0 ? v * x : v * y)) };
    }),
  );
}
