import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, mkdir, realpath, rm, writeFile, readFile, access, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { pdfkitDifference } from "./pdfkitDiff.mjs";
import { pdfPages } from "./pdfPages.mjs";

const cli =
  process.env.CANVAS_TEST_CLI ?? fileURLToPath(new URL("../../cli/target/debug/carbon", import.meta.url));
const server =
  process.env.CANVAS_TEST_SERVER ??
  fileURLToPath(new URL("../src-tauri/target/debug/carbon-serve", import.meta.url));
await Promise.all([access(cli), access(server)]);
const home = await realpath(await mkdtemp(path.join(tmpdir(), "canvas-")));
if (process.env.CANVAS_TEST_CHROMIUM) await symlink(process.env.CANVAS_TEST_CHROMIUM, path.join(home, "chromium"), "dir");
const project = path.join(home, "project");
await mkdir(project);
const env = {
  ...process.env,
  CARBON_HOME: home,
  CARBON_ENDPOINT: path.join(home, "carbon.sock"),
  CARBON_NO_ANALYTICS: "1",
  CARBON_SESSION_ID: "canvas-preview-test",
};
const child = spawn(server, ["--port", "0"], { env, stdio: "ignore" });
const exited = new Promise((resolve) => child.once("exit", resolve));
let canvas;
let count = 0;
function run(args, expectedError) {
  const options = ["canvas", "--project", project, ...(canvas ? ["--canvas", canvas] : [])];
  const result = spawnSync(cli, [...options, ...args], { env, encoding: "utf8", timeout: 135000 });
  if (result.error) throw result.error;
  if (expectedError) {
    assert.notEqual(result.status, 0, args.join(" "));
    assert.match(result.stderr, expectedError);
  } else {
    assert.equal(result.status, 0, args.join(" ") + "\n" + result.stderr);
  }
  count++;
  if (!expectedError) return args.includes("screenshot") || args.includes("export") ? result.stdout.trim() : JSON.parse(result.stdout);
}

try {
  for (let i = 0; ; i++) {
    try {
      await access(env.CARBON_ENDPOINT);
      break;
    } catch (err) {
      if (i > 200 || child.exitCode !== null) throw err;
      await delay(50);
    }
  }
  assert.deepEqual(run(["projects"]), []);
  run(["--revision", "stale", "attach"], /revision applies to document/i);
  run(["attach"]);
  assert.equal(run(["projects"])[0].path, project);
  run(["folder", "designs"]);
  canvas = run(["create"]).name;
  assert.equal(run(["search", canvas]).canvases[0].name, canvas);
  const first = run(["read"]);
  assert.equal(first.data.pages[0].id, "page-1");
  const id = (...args) => run(args).data.id;
  const page = id("page", "add", "Checkout");
  run(["--revision", first.revision, "page", "rename", page, "Stale"], /revision changed/i);
  run(["page", "rename", page, "Cart"]);
  const frame = id("layer", "add", "Frame", page);
  assert.deepEqual(run(["layer", "presets"]).data.Phone["iPhone 16"], [393, 852]);
  run(["layer", "preset", frame, "iPhone 16"]);
  const text = id("layer", "add", "Text", page, "--parent", frame);
  const duplicates = run(["layer", "duplicate", frame, "--count", "2", "--offset", "-8,12"]).data.copies;
  const rowCopy = duplicates[1];
  run(["preview", "layer", "text", rowCopy.idMap[text], "Copy"]);
  const nested = run(["preview", "layer", "duplicate", frame, "--parent", rowCopy.id]).data.copies[0];
  run(["preview", "layer", "style", nested.idMap[text], "opacity", "75%"]);
  run(["preview", "save"]);
  const copied = run(["read"]).data.elements;
  assert.equal(copied.find(layer => layer.id === nested.id).parent, rowCopy.id);
  assert.equal(copied.find(layer => layer.id === nested.idMap[text]).style.opacity, "75%");
  assert.equal(copied.find(layer => layer.id === rowCopy.idMap[text]).text, "Copy");
  assert.equal(copied.find(layer => layer.id === rowCopy.id).y, 24);
  for (const { id } of duplicates) run(["layer", "remove", id]);
  const accent = id("token", "add", "Color", "accent", "#112233");
  const markup = '<div style="display:flex;gap:8px">\n <span style="color:var(--accent)">Inbox</span>\n</div>';
  const rowIds = run(["preview", "layer", "html", page, "--parent", frame, "--markup", markup]).data.ids;
  const group = run(["preview", "read"]).data.elements.filter(l => rowIds.includes(l.id));
  assert.deepEqual(group.map(l => l.kind), ["Frame", "Text"]);
  assert.equal(group[0].parent, frame);
  assert.equal(group[0].style.flexDirection, "row");
  assert.equal(group[1].parent, rowIds[0]);
  assert.equal(group[1].effects[0].fields.color, "@" + accent);
  run(["preview", "cancel"]);
  run(["layer", "html", page, "--markup", "<div><button>Go</button></div>"], /unsupported.*button/i);
  run(["layer", "html", page, "--markup", "<span>A</span><span>B</span>"], /one HTML group/i);
  run(["layer", "html", page, "--markup", '<svg style="margin:1px"></svg>'], /unsupported SVG style/i);
  const svgGroup = '<div style="font-size:32px;padding:1em;color:var(--accent)">' +
    '<span>Title</span><svg style="width:100px;height:75px"><rect width="10" height="10" fill="currentColor"/></svg></div>';
  const svgIds = run(["preview", "layer", "html", page, "--markup", svgGroup]).data.ids;
  const svgLayers = run(["preview", "read"]).data.elements.filter(l => svgIds.includes(l.id));
  assert.equal(svgLayers[0].style.fontSize, "32px");
  assert.equal(svgLayers[1].style.fontSize, "inherit");
  assert.equal(svgLayers[2].style.width, "100px");
  assert.equal(svgLayers[2].style.height, "75px");
  assert.equal(svgLayers[3].effects[0].fields.color, "@" + accent);
  run(["preview", "cancel"]);
  const beforeStyle = run(["read"]);
  run(["layer", "style", frame, "width=240px", "bogus=80px"], /unsupported/i);
  assert.deepEqual(run(["read"]), beforeStyle);
  run(["layer", "style", frame, "width=240px", "height=80px"]);
  run(["undo"]);
  assert.deepEqual(run(["read"]), beforeStyle);
  const capturePage = id("page", "add", "Capture checks");
  const rounded = id("layer", "add", "Frame", capturePage);
  run(["layer", "resize", rounded, "80px", "80px"]);
  const squareChild = id("layer", "add", "Rectangle", capturePage, "--parent", rounded);
  run(["layer", "move", squareChild, "0", "0"]);
  run(["layer", "resize", squareChild, "80px", "80px"]);
  const snapshot = async layer => {
    const result = run(["screenshot", layer, "--out", path.join(home, "capture.png")]);
    return readFile(result);
  };
  const line = id("layer", "add", "Vector", capturePage, "--path", "M0 0 L90 0");
  const lineStroke = run(["effect", "list", line]).data.find(effect => effect.kind === "Stroke");
  run(["effect", "set", line, lineStroke.id, "width", "10px"]);
  const linePng = await readFile(run(["export", line, "--format", "png", "--out", path.join(home, "line.png")]));
  assert.deepEqual([linePng.readUInt32BE(16), linePng.readUInt32BE(20)], [100, 11]);
  const square = await snapshot(rounded);
  run(["layer", "style", rounded, "borderRadius", "20px"]);
  const uniform = await snapshot(rounded);
  assert.notDeepEqual(uniform, square);
  run(["layer", "style", rounded, "borderRadius", "0px"]);
  for (const corner of ["TopLeft", "TopRight", "BottomRight", "BottomLeft"]) {
    run(["layer", "style", rounded, "border" + corner + "Radius", "20px"]);
  }
  assert.deepEqual(await snapshot(rounded), uniform);
  const external = id("layer", "add", "React", capturePage, "--parent", rounded);
  run(["layer", "code", external, "--code", 'import confetti from "canvas-confetti"; export default () => <button onClick={confetti}>Play</button>']);
  run(["screenshot", external], /bundled React.*inline CSS/i);
  await snapshot(squareChild);
  run(["layer", "flow", rounded, "horizontal"]);
  await snapshot(squareChild);
  const multiPdf = path.join(home, "multi.pdf");
  run(["export", squareChild, squareChild, "--format", "pdf", "--out", multiPdf]);
  run(["export", ...Array(257).fill(squareChild), "--format", "pdf", "--out", multiPdf], /256 PDF pages/i);
  assert.equal((await readFile(multiPdf)).subarray(0, 5).toString(), "%PDF-");
  // Slides sit far out on the board, an offset that once shrank every page and spilled onto pages of its own.
  const slides = [[1080, 1350, "Theo's agents stop when Theo does."], [600, 400, "Mixed sizes"], [1080, 1350, "Last slide"]];
  const slideIds = slides.map(([width, height, headline]) => run(["layer", "html", capturePage, "--markup",
    `<div style="width:${width}px;height:${height}px;background:#0a0a0a">` +
    `<div style="position:absolute;left:40px;top:${height - 260}px;width:${width - 80}px;font-size:110px;font-weight:800;line-height:0.9;color:#fafafa">${headline}</div>` +
    "</div>"]).data.ids[0]);
  for (const [index, slide] of slideIds.entries()) run(["layer", "move", slide, String(1200 * (index + 1)), "4800"]);
  const slidesPdf = path.join(home, "slides.pdf");
  run(["export", ...slideIds, "--format", "pdf", "--out", slidesPdf]);
  const printed = pdfPages(await readFile(slidesPdf));
  assert.equal(printed.length, slides.length, "one page per frame");
  for (const [index, [width, height, headline]] of slides.entries()) {
    const page = printed[index];
    // Chromium rounds a page to the nearest 1/300 inch.
    assert.ok(Math.abs(page.width - width) < 0.25 && Math.abs(page.height - height) < 0.25,
      `page ${index + 1} is ${page.width}×${page.height} pt, not ${width}×${height}`);
    assert.ok(Math.abs(page.largestText - 110) < 0.5, `page ${index + 1} prints its 110px headline at ${page.largestText} pt`);
    assert.ok(page.text.replace(/\s/g, "").includes(headline.replace(/\s/g, "")), `page ${index + 1} reads "${page.text}"`);
    // Skia writes a background clipped to text as a soft mask, and prints most of it as a box over the glyphs.
    assert.equal(page.masked, false, `page ${index + 1} paints its text through a mask`);
  }
  // Small soft shadows on rounded layers inside a clipped, rounded window, as on the C3 carousel.
  const shadowed = run(["layer", "html", capturePage, "--markup",
    '<div style="display:block;width:600px;height:400px;background:#e4e2dd">' +
    '<div style="position:absolute;left:40px;top:30px;display:block;width:520px;height:340px;overflow:hidden;border-radius:12px;background:#e4e2dd">' +
    '<div style="position:absolute;left:150px;top:30px;width:300px;height:56px;overflow:hidden;border-radius:15px;background:#2a2a2a;box-shadow:0 0 0 1.5px #555555, 0 6px 18px rgba(0,0,0,0.35)"></div>' +
    '<div style="position:absolute;left:110px;top:140px;display:block;width:300px;height:120px;overflow:hidden;border-radius:28px;background:#2a2a2a;box-shadow:0 12px 37px rgba(0,0,0,0.4)">' +
    '<div style="position:absolute;left:24px;top:40px;width:252px;font-size:24px;color:#fafafa">Canvas chat</div></div></div></div>']).data.ids[0];
  run(["layer", "move", shadowed, "0", "6400"]);
  const shadowPdf = path.join(home, "shadow.pdf"), shadowPng = path.join(home, "shadow.png");
  run(["export", shadowed, "--format", "pdf", "--out", shadowPdf]);
  run(["export", shadowed, "--format", "png", "--out", shadowPng]);
  const [shadowPage] = pdfPages(await readFile(shadowPdf));
  assert.ok(shadowPage.text.includes("Canvas chat"), `the shadowed card reads "${shadowPage.text}"`);
  // A blurred box-shadow written as a luminosity soft mask prints as a grey box in PDFKit.
  assert.equal(shadowPage.masked, false, "a shadow is painted through a soft mask");
  const shadowDiff = await pdfkitDifference(shadowPdf, shadowPng);
  if (shadowDiff !== null) assert.ok(shadowDiff < 0.02, `PDFKit draws the shadows ${(shadowDiff * 100).toFixed(1)}% off the PNG`);
  // Each card below is a frame of soft shadows PDFKit must draw as the PNG does.
  const cards = [];
  const card = inner => {
    const id = run(["layer", "html", capturePage, "--markup",
      `<div style="display:block;width:400px;height:300px;background:#f4f3ef">${inner}</div>`]).data.ids[0];
    run(["layer", "move", id, String(800 * cards.length), "7200"]);
    cards.push(id);
    return [id, run(["read"]).data.elements.filter(l => l.parent === id).map(l => l.id)];
  };
  const matchesPng = async (id, name, what) => {
    const pdf = path.join(home, name + ".pdf"), png = path.join(home, name + ".png");
    run(["export", id, "--format", "pdf", "--out", pdf]);
    run(["export", id, "--format", "png", "--out", png]);
    const diff = await pdfkitDifference(pdf, png);
    if (diff !== null) assert.ok(diff < 0.02, `PDFKit draws ${what} ${(diff * 100).toFixed(1)}% off the PNG`);
  };
  const soft = "box-shadow:0 20px 60px 10px rgba(0,0,0,0.7)";
  const [hiddenCard, [hidden, faded]] = card(
    `<div style="position:absolute;left:40px;top:60px;width:140px;height:120px;background:#2a2a2a;${soft}"></div>` +
    `<div style="position:absolute;left:220px;top:60px;width:140px;height:120px;background:#2a2a2a;${soft}"></div>`);
  run(["layer", "style", hidden, "display", "none"]);
  run(["layer", "style", faded, "opacity", "0%"]);
  await matchesPng(hiddenCard, "hidden", "the shadows of hidden layers");
  // CSS paints the first shadow on top: the red glow covers the sharp blue ring listed after it.
  const [orderCard] = card(
    '<div style="position:absolute;left:100px;top:90px;width:200px;height:120px;background:#ffffff;' +
    'box-shadow:0 0 6px 14px #e0201c, 0 0 0 14px #1c3fe0"></div>');
  await matchesPng(orderCard, "order", "a blurred shadow over a sharp one");
  // Two overlapping shadows on a half-opaque layer composite as one group, then take the opacity once.
  const [fadedCard] = card(
    '<div style="position:absolute;left:120px;top:90px;width:160px;height:100px;background:#ffffff;opacity:50%;' +
    'box-shadow:0 0 30px 34px #000000, 0 10px 30px 34px #000000"></div>');
  await matchesPng(fadedCard, "faded", "overlapping shadows on a half-opaque layer");
  // Exported on its own, a layer's page is its border box, so its shadow shows only in the rounded
  // corners; prepare() hides everything else in the scene, which the replacement must not inherit.
  const [, [round]] = card(
    '<div style="position:absolute;left:100px;top:50px;width:200px;height:200px;border-radius:100px;background:#2a2a2a;' +
    'box-shadow:0 0 0 1px #f4f3ef, 0 0 40px 20px #000000"></div>');
  await matchesPng(round, "round", "the corners of a directly exported shadowed layer");
  run(["page", "remove", capturePage]);
  const beforePreview = run(["read"]);
  const heading = id("preview", "layer", "add", "Text", page, "--parent", frame);
  run(["preview", "layer", "text", heading, "Payment"]);
  run(["preview", "effect", "add", heading, "Fill"]);
  assert.equal(run(["preview", "read"]).data.elements.find(l => l.id === heading).text, "Payment");
  assert.deepEqual(run(["read"]), beforePreview);
  run(["preview", "--session", "another-agent", "cancel"], /another agent/i);
  run(["preview", "save"]);
  assert.equal(run(["read"]).data.elements.find(l => l.id === heading).text, "Payment");
  run(["undo"]);
  assert.deepEqual(run(["read"]), beforePreview);
  run(["preview", "layer", "rename", frame, "Unsaved"]);
  run(["preview", "cancel"]);
  assert.deepEqual(run(["read"]), beforePreview);
  run(["preview", "layer", "rename", frame, "Agent"]);
  run(["layer", "rename", frame, "User"]);
  run(["preview", "save"], /changed during preview/i);
  run(["preview", "cancel"]);
  assert.equal(run(["read"]).data.elements.find(l => l.id === frame).name, "User");
  run(["layer", "rename", text, "Label"]);
  run(["layer", "text", text, "Continue"]);
  run(["layer", "parent", text]);
  run(["layer", "parent", text, frame]);
  run(["layer", "replace-color", frame, "#202020", "#111111"]);
  const temporary = id("layer", "add", "Rectangle", page);
  run(["layer", "remove", temporary]);
  run(["layer", "move", frame, "-5", "2"]);
  run(["layer", "nudge", frame, "3", "-2"]);
  run(["layer", "resize", frame, "375px", "812px"]);
  run(["layer", "parent", frame, frame], /hierarchy/i);
  const component = id("layer", "add", "React", page, "--parent", frame);
  run(["layer", "sizing", component, "height", "hug"]);
  for (const ids of [[text, component], [component, text]])
    run(["styles", ...ids], /only the open board can measure/);
  run(["layer", "remove", component]);
  const token = id("token", "add", "Radius", "Card", "12");
  run(["token", "rename", token, "Corner"]);
  const copy = id("token", "duplicate", token);
  assert.equal(run(["token", "list", "--query", "Corner"]).data.length, 2);
  run(["token", "remove", copy]);
  run(["token", "apply", token, frame, "borderRadius"]);
  run(["token", "set", token, "24"]);
  const styles = run(["styles", frame, text]).data;
  assert.equal(styles[frame]["border-top-left-radius"], "24px");
  assert.equal(styles[frame].width, "375px");
  assert.equal(styles[text]["white-space"], "pre-wrap");
  const jsx = run(["export-jsx", frame]).data.jsx;
  assert.match(jsx, /var\(--Corner\)/);
  assert.ok(jsx.includes(JSON.stringify(text)) && jsx.includes('"Continue"'));
  run(["token", "remove", token]);
  const effect = id("effect", "add", frame, "Fill");
  const file = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==", "base64");
  await writeFile(path.join(project, "fill.png"), file);
  run(["effect", "image", frame, effect, "fill.png"]);
  const output = path.join(home, "exported.png");
  run(["fill-image", frame, "--effect", effect, "--out", output]);
  assert.deepEqual(await readFile(output), file);
  const jsxPath = path.join(home, "Frame.jsx");
  const exported = run(["export-jsx", frame, "--no-ids", "--tailwind", "--out", jsxPath]);
  assert.equal(await readFile(jsxPath, "utf8"), exported.data.jsx);
  assert.match(exported.data.jsx, /className=/);
  assert.match(exported.data.jsx, /data:image\/png/);
  assert.doesNotMatch(exported.data.jsx, / id=/);
  assert.match(run(["styles", frame]).data[frame].width, /px$/);

  assert.equal(run(["effect", "list", frame]).data[0].fields.image, "data:image/png;base64," + file.toString("base64"));
  run(["effect", "set", frame, effect, "type", "Linear"]);
  const stop = id("effect", "add-stop", frame, effect, "#abc", "50%");
  const earlier = id("effect", "add-stop", frame, effect, "#fff", "20%");
  const stops = () => run(["effect", "list", frame]).data.find(e => e.id === effect).stops.map(s => s.id);
  assert.deepEqual(stops(), [earlier, stop]);
  run(["effect", "set-stop", frame, effect, stop, "#fff", "10%"]);
  assert.deepEqual(stops(), [stop, earlier]);
  run(["effect", "disable", frame, effect]);
  run(["effect", "enable", frame, effect]);
  run(["effect", "move", frame, effect, "1"]);
  run(["effect", "remove-stop", frame, effect, stop]);
  run(["effect", "remove", frame, effect]);
  run(["page", "paint", page, "#dedede", "--opacity", "80%"]);
  const temporaryPage = id("page", "add", "Temporary");
  run(["page", "remove", temporaryPage]);
  assert.equal(run(["page", "list"]).data.length, 2);
  await writeFile(path.join(project, "DESIGN.md"), "---\ncolors:\n  primary: '#667788'\n---\n");
  assert.equal(run(["token", "import", "DESIGN.md"]).data.ids.length, 1);
  assert.equal(run(["token", "import", "DESIGN.md"]).data.ids.length, 0);
  run(["token", "import", "../projects.json"], /attached project/i);
  const stroke = id("stroke", "draw", page, "[[1,2],[3,4]]");
  run(["stroke", "draw", page, "[[]]"], /unsupported/i);
  assert.deepEqual(run(["stroke", "list", page]).data[0].points, [[1,2], [3,4]]);
  run(["stroke", "erase", page, stroke]);
  const pin = id("comment", "add", page, "2", "3", "Align this");
  run(["comment", "edit", page, pin, "Move this"]);
  run(["comment", "remove", page, pin]);
  run(["undo"]);
  assert.equal(run(["comment", "list", page]).data[0].text, "Move this");
  run(["redo"]);
  assert.deepEqual(run(["comment", "list", page]).data, []);
  const layers = run(["layer", "list", "--page", page]).data;
  assert.equal(layers.find((l) => l.id === frame).style.borderRadius, "24px");
  run(["layer", "style", frame, "madeUpStyle", "12px"], /unsupported/i);
  const grid = id("preview", "layer", "add", "Frame", page);
  const childId = id("preview", "layer", "add", "Rectangle", page, "--parent", grid, "--x", "-200");
  const star = id("preview", "layer", "shape", "Star", page, "--parent", grid, "--count", "7");
  const edit = (...args) => run(["preview","layer", ...args]).data;
  edit("resize", grid, "calc(50% - 10vw)", "180px");
  edit("flow", grid, "grid", "--columns", "2");
  edit("padding", grid, "all", "10px");
  edit("gap", grid, "column", "12");
  run(["preview","layer","padding",grid,"all","bad-length"], /Invalid padding/i);
  edit("sizing", childId, "width", "fill");
  edit("layout-align", grid, "start", "start");
  edit("shape-count", star, "9");
  edit("flip", star, "vertical");
  edit("rotate", star, "90");
  const sized = (...args) => run(["--viewport","1000x700","--board-size","800x600","preview", ...args]).data;
  assert.equal(sized("layer","measure",grid).width, 300);
  const box = sized("layer","measure",childId);
  assert.equal(box.x, 10);
  assert.equal(box.width, 134);
  const starBox = sized("layer","measure",star);
  assert.equal(starBox.x, 156);
  const png = path.join(home, "review.png");
  assert.equal(run(["--viewport","1000x700","--board-size","800x600","preview","screenshot", grid, "--scale", "2", "--out", png]), png);
  const header = await readFile(png);
  assert.equal(header.subarray(1, 4).toString(), "PNG");
  assert.equal(header.readUInt32BE(16), 600);
  assert.equal(header.readUInt32BE(20), 360);
  assert.match(sized("export-svg",grid).markup, /translate\(156 /);
  sized("layer","flow",grid,"free");
  assert.deepEqual(sized("layer","measure", childId), box);
  assert.deepEqual(sized("layer","measure", star), starBox);
  sized("layer","align",childId,"right");
  assert.equal(sized("layer","measure",childId).x,166);
  const svg = edit("pen",page,"M0 0 L30 15 L50 30").id;
  edit("point",svg,"split","0","0","0.5");
  assert.equal(edit("points",svg)[0].points.length,4);
  edit("point",svg,"move","0","1","8","3");
  edit("point",svg,"toggle","0","1");
  edit("point",svg,"handle-in","0","1","3","2");
  edit("point",svg,"remove","0","1");
  edit("fill-rule",svg,"evenodd");
  const pencil = edit("pencil",page,"[[3,7],[11,14],[17,27]]").id;
  assert.ok(edit("points",pencil)[0].points.length >= 2);
  edit("sizing", grid, "height", "fixed");
  edit("radius",grid,"8px");
  const shadow = id("preview","effect","add",grid,"Shadow");
  run(["preview","effect","kind",grid,shadow,"Inner shadow"]);
  edit("replace-color", grid, "#fff", "#123456");
  assert.ok(edit("colors",grid).some(e => e.value === "#123456"));
  const colorRevision = run(["preview", "read"]).revision;
  for (const value of ["invalid-css-paint", "@missing"]) {
    run(["preview", "layer", "replace-color", grid, "#123456", value], /CSS color/i);
  }
  assert.equal(run(["preview", "read"]).revision, colorRevision);
  edit("color-opacity",grid,"#123456","50");
  assert.ok(edit("colors",grid).some(e => e.value === "#12345680"));
  const paint = id("preview","effect","add",grid,"Fill");
  run(["preview","effect","opacity",grid,paint,"43"]);
  run(["preview","effect","reorder",grid,paint,"1"]);
  assert.equal(run(["preview","read"]).data.elements.find(l=>l.id===grid).effects.find(e=>e.id===paint).fields.opacity,"43%");
  const image = edit("media",page,"fill.png","--parent",grid).id;
  assert.equal(sized("layer","measure",image).width,1);
  run(["preview","layer","media",page,"../projects.json"],/attached project/i);
  run(["preview","layer","shape-count",star,"2"], /3 to 1024/i);
  const caption = edit("add","Text",page).id;
  edit("text",caption,"Canvas 123");
  edit("style",caption,"fontFamily","Geist Mono Variable");
  edit("sizing",caption,"width","hug");
  const textBox = sized("layer","measure",caption);
  assert.equal(textBox.width,96);
  assert.ok(Math.abs(textBox.height - 22.4) < 0.02);
  sized("layer","sizing",caption,"width","fixed");
  edit("style", caption, "fontSize", "2em");
  edit("resize", caption, "10em", "1px");
  assert.equal(sized("layer", "measure", caption).width, 260);
  assert.equal(run(["--board-font", "16px/1.5 sans-serif", "preview", "layer", "measure", caption]).data.width, 320);
  run(["--board-font", "invalid-font", "preview", "layer", "measure", caption], /Invalid board font/i);
  const clip = Buffer.from("GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQRChYECGFOAZwEAAAAAAAFiEU2bdLlNu4tTq4QVSalmU6yBbk27i1OrhBZUrmtTrIGTTbuLU6uEH0O2dVOsgdRNu4xTq4QcU7trU6yCAVDsrgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmoCrXsYMPQkBEiYQ/gAAATYCGQ2hyb21lV0GGQ2hyb21lFlSua7yuuteBAXPFh++89RO4TvCDgQFV7oEBhoVWX1ZQOOCdsIEYuoEQU8CBAVWwkFWxgQFVuYECVbqBDVW7gQEfQ7Z1AQAAAAAAAHDngQCg66G/gQAAANACAJ0BKhgAEAAABwiFhYiZhIgBJBAXZdAfwBBn8LQA/vOk//8/M7txf1W//5h4/zDx/mHj/5g3XZAAdaGnpqXugQGloDACAJ0BKhgAEAAABwiFhYiZhIgBJBAASI9cAP7/uoMAHFO7a427i7OBALeG94EB8YHU","base64");
  await writeFile(path.join(project,"clip.webm"),clip);
  const videoId = edit("media",page,"clip.webm").id;
  const video = run(["preview","read"]).data.elements.find(l => l.id === videoId);
  assert.equal(video.kind,"Video");
  assert.equal(video.style.width,"24px");
  assert.equal(video.style.height,"16px");
  assert.match(video.poster,/^data:image\/jpeg;base64,/);
  const saved = run(["read"]);
  const committed = run(["preview","save"]).revision;
  assert.ok(run(["export-jsx",videoId]).data.jsx.includes("poster={" + JSON.stringify(video.poster) + "}"));
  const pdf = path.join(home, "frames.pdf");
  assert.equal(run(["export", grid, childId, "--format", "pdf", "--out", pdf]), pdf);
  assert.equal((await readFile(pdf)).subarray(0, 5).toString(), "%PDF-");

  assert.equal(run(["layer","measure",image]).data.width,1);
  run(["--revision",saved.revision,"layer","shape-count",star,"11"], /revision changed/i);
  run(["--revision",committed,"layer","shape-count",star,"11"]);
  assert.equal(run(["read"]).data.elements.find(l=>l.id===star).shape.count,11);
  run(["undo"]);
  assert.equal(run(["read"]).revision,committed);
  run(["undo"]);
  assert.deepEqual(run(["read"]), saved);
  // PNG decoders ignore trailing bytes. Incompressible data exercises the real save envelope.
  await writeFile(path.join(project, "large.png"), Buffer.concat([file, randomBytes(7 << 20)]));
  const imported = run(["preview", "layer", "media", page, "large.png"]);
  run(["preview", "layer", "media", page, "large.png"], /too large to save/i);
  run(["preview", "layer", "duplicate", imported.data.id], /too large to save/i);
  assert.equal(run(["preview", "layer", "measure", imported.data.id]).revision, imported.revision);
  const mediaRevision = run(["preview", "save"]).revision;
  run(["layer", "duplicate", imported.data.id], /too large to save/i);
  assert.equal(run(["layer", "measure", imported.data.id]).revision, mediaRevision);
  run(["undo"]);
  run(["view", "open"], /desktop window/i);
  run(["preview", "layer", "rename", frame, "Before move"]);
  run(["move", "designs"]);
  run(["preview", "save"], /unavailable|No such file/i);
  run(["--folder", "designs", "preview", "save"], /no pending preview/i);
  run(["--folder", "designs", "archive"]);
  assert.equal(run(["list", "--archived"]).canvases[0].name, canvas);
  run(["--folder", "designs", "restore"]);
  assert.equal(run(["--folder", "designs", "read"]).data.elements.length, 2);
  console.log(count + " Canvas CLI calls passed on an isolated server.");
} finally {
  child.kill();
  await exited;
  await rm(home, { recursive: true, force: true });
}
