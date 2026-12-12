// The app's Atom avatars, ported to plain JS for the site: halftone molecules with the same twelve shapes,
// nine colours and presence poses as apps/desktop/src/components/atoms (looks.ts, moleculeGeometry.ts,
// halftoneMolecule.ts, molecule.ts). Keep the numbers in step with those files, or the site's Atoms stop
// looking like the app's.
(() => {
    const TAU = Math.PI * 2;

    const ring = (count, radius) => Array.from({ length: count }, (_, i) => {
        const a = TAU * i / count;
        return [radius * Math.cos(a), radius * Math.sin(a), 0];
    });
    const star = (color, dirs) => {
        const tips = dirs.map(([x, y, z]) => { const s = 2.6 / Math.hypot(x, y, z); return [x * s, y * s, z * s]; });
        return { color, points: [[0, 0, 0], ...tips], cores: [0], bonds: tips.map((_, i) => [0, i + 1]) };
    };
    const axes = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];

    const MODELS = {
        carbon: star('#d4136f', [[1, 1, 1], [1, -1, -1], [-1, 1, -1], [-1, -1, 1]]),
        pair: { color: '#1964d6', points: [[-1.45, 0, 0], [1.45, 0, 0]], cores: [0], bonds: [[0, 1]] },
        elbow: star('#e45f12', [[1, .68, 0], [-1, .68, 0]]),
        tripod: star('#048969', ring(3, 1)),
        tee: star('#7e41cd', axes.slice(0, 3)),
        compass: star('#0786a5', axes.slice(0, 4)),
        spindle: star('#b52945', [...ring(3, 1), ...axes.slice(4)]),
        octa: star('#5358ca', axes),
        zigzag: { color: '#a47a0a', points: [[-2.65, -.65, 0], [-1, 1.05, .25], [.95, -.85, .1], [2.65, .85, -.2]], cores: [1, 2], bonds: [[0, 1], [1, 2], [2, 3]] },
        delta: { color: '#b83186', points: ring(3, 2.1), cores: [0], bonds: [[0, 1], [1, 2], [2, 0]] },
        halo: { color: '#5a850e', points: ring(6, 2.65), cores: [0, 2, 4], bonds: [[0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [5, 0]] },
        twin: { color: '#bd441d', points: [[-1.05, 0, 0], [1.05, 0, 0], [-2.25, 1.65, .45], [-2.25, -1.65, -.45], [2.25, 1.65, -.45], [2.25, -1.65, .45]], cores: [0, 1], bonds: [[0, 1], [0, 2], [0, 3], [1, 4], [1, 5]] },
    };
    const COLORS = {
        blue: '#286dff', teal: '#12b6a6', green: '#1abe70', yellow: '#e9ab18',
        orange: '#fb781b', red: '#fc344a', pink: '#e93b9e', violet: '#925cf4', gray: '#888888',
    };

    const CAMERA = 3.3 / (Math.tan(Math.PI / 12) * 0.62);
    const FIELD = 2 * CAMERA * Math.tan(Math.PI / 12) * 0.655;
    const STEM_TOP = [0, 2.26, 0], STOP_DOT = [0, -2.04, 0], STEM_FOOT = [0, -0.35, 0];
    const LAMP_STEPS = 6;
    const between = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

    function bondWalk(bonds, root) {
        const visited = new Set(), path = [root];
        (function walk(node) {
            bonds.forEach(([a, b], i) => {
                if (visited.has(i) || (a !== node && b !== node)) return;
                visited.add(i);
                const next = a === node ? b : a;
                path.push(next); walk(next); path.push(node);
            });
        })(root);
        return path;
    }

    function halftone(look, size, color, dark) {
        const model = MODELS[look];
        const basePitch = ['carbon', 'spindle', 'octa'].includes(look) ? 0.9 : -0.34;
        const colored = model.points.map((_, i) => model.cores.includes(i));
        const radius = colored.map(core => core ? 1 : 0.72);
        const scale = 3.32 / Math.max(...model.points.map((p, i) => Math.hypot(...p) + radius[i]));
        const grid = Math.min(84, Math.max(28, Math.round(size * 1.1)));
        const step = FIELD / grid;
        const depth = new Float32Array(grid * grid), dots = new Float32Array(grid * grid), inks = new Uint8Array(grid * grid);
        const root = model.cores[0], walk = bondWalk(model.bonds, root);
        const baseInks = [dark ? '#f3f3f2' : '#0c0c0d', color || model.color];
        const palette = [...baseInks];
        for (let level = 1; level <= LAMP_STEPS; level++) for (const ink of baseInks) palette.push(`color-mix(in srgb, ${ink}, #ffbd38 ${100 * level / LAMP_STEPS}%)`);
        let foldAmount = 0, lamp, brightness = 0;

        function visit(center, extent, hit) {
            const near = CAMERA / (CAMERA - center[2] - extent[2]), far = CAMERA / (CAMERA - center[2] + extent[2]);
            const left = center[0] - extent[0], right = center[0] + extent[0], top = center[1] + extent[1], bottom = center[1] - extent[1];
            const x0 = Math.max(0, Math.floor(grid / 2 + Math.min(left * near, left * far) / step) - 1);
            const x1 = Math.min(grid, Math.ceil(grid / 2 + Math.max(right * near, right * far) / step));
            const y0 = Math.max(0, Math.floor(grid / 2 - Math.max(top * near, top * far) / step));
            const y1 = Math.min(grid, Math.ceil(grid / 2 - Math.min(bottom * near, bottom * far) / step));
            for (let row = y0; row < y1; row++) {
                const y = (grid / 2 - row - 0.5) * step;
                for (let col = x0; col < x1; col++) {
                    const x = (col - grid / 2 + 0.5 + (row % 2) / 2) * step;
                    hit(row * grid + col, x, y, -x / CAMERA, -y / CAMERA);
                }
            }
        }
        function shade(i, z, nx, ny, nz, core, x, y) {
            if (z <= depth[i]) return;
            depth[i] = z;
            const key = Math.max(0, (-5 * nx + 6 * ny + 6 * nz) / Math.sqrt(97));
            const rim = Math.max(0, (5 * nx - 2 * ny - 4 * nz) / Math.sqrt(45));
            const diffuse = 0.35 * (0.63 + 0.37 * ny) + 0.83 * key + 0.16 * rim;
            const light = Math.min(1, 1.055 * Math.pow(diffuse, 1 / 2.4) - 0.055);
            const luminance = (core ? 0.25 : 0.95 - 0.70 * foldAmount) * light;
            dots[i] = 0.56 * Math.sqrt(Math.min(1, 0.1 + (1 - luminance) * 1.15));
            let glow = 0;
            if (lamp) {
                const dx = x - lamp[0], dy = y - lamp[1], dz = z - lamp[2];
                glow = brightness * Math.max(0, 1 - (dx * dx + dy * dy + dz * dz) / (2.65 * scale * scale));
                dots[i] += 0.09 * glow;
            }
            inks[i] = 2 * Math.round(LAMP_STEPS * glow) + Number(core);
        }
        function sphere(p, r, core) {
            visit(p, [r, r, r], (i, x, y, dx, dy) => {
                const ox = x - p[0], oy = y - p[1], oz = -p[2];
                const a = 1 + dx * dx + dy * dy, b = ox * dx + oy * dy + oz;
                const disc = b * b - a * (ox * ox + oy * oy + oz * oz - r * r);
                if (disc <= 0) return;
                const z = (Math.sqrt(disc) - b) / a;
                shade(i, z, (ox + dx * z) / r, (oy + dy * z) / r, (oz + z) / r, core, x + dx * z, y + dy * z);
            });
        }
        function bond(p, q, rA, rB, coreA, coreB) {
            const vx = q[0] - p[0], vy = q[1] - p[1], vz = q[2] - p[2], length = Math.hypot(vx, vy, vz);
            if (length < 0.0001) return;
            const ux = vx / length, uy = vy / length, uz = vz / length, taper = (rB - rA) / length, r = Math.max(rA, rB);
            visit([p[0] + vx / 2, p[1] + vy / 2, p[2] + vz / 2], [Math.abs(vx) / 2 + r, Math.abs(vy) / 2 + r, Math.abs(vz) / 2 + r], (i, x, y, dx, dy) => {
                const ox = x - p[0], oy = y - p[1], oz = -p[2];
                const along = ox * ux + oy * uy + oz * uz, slope = dx * ux + dy * uy + uz;
                const rayRadius = rA + along * taper, radiusSlope = slope * taper;
                const a = 1 + dx * dx + dy * dy - slope * slope - radiusSlope * radiusSlope;
                const b = ox * dx + oy * dy + oz - along * slope - rayRadius * radiusSlope;
                const disc = b * b - a * (ox * ox + oy * oy + oz * oz - along * along - rayRadius * rayRadius);
                if (disc <= 0 || Math.abs(a) < 1e-8) return;
                const z = (Math.sqrt(disc) - b) / a, h = along + z * slope;
                if (h < 0 || h > length) return;
                const surfaceRadius = rA + taper * h, normalHeight = h + surfaceRadius * taper, normalLength = surfaceRadius * Math.sqrt(1 + taper * taper);
                shade(i, z, (ox + z * dx - ux * normalHeight) / normalLength, (oy + z * dy - uy * normalHeight) / normalLength,
                    (oz + z - uz * normalHeight) / normalLength, h < length / 2 ? coreA : coreB, x + dx * z, y + dy * z);
            });
        }

        return (ctx, pose, fold, signal, signalAge) => {
            const yaw = pose.yaw + 0.3, pitch = basePitch + pose.pitch, roll = -0.7 + pose.roll;
            const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
            const cr = Math.cos(roll), sr = Math.sin(roll), ch = Math.cos(0.55), sh = Math.sin(0.55);
            const points = model.points.map(([x, y, z]) => {
                const joint = 0.2 + pose.flex * x / 2.6;
                const jx = x * Math.cos(joint) - y * Math.sin(joint), jy = x * Math.sin(joint) + y * Math.cos(joint);
                const tx = cy * jx + sy * z, tz = -sy * jx + cy * z;
                const ty = cp * jy - sp * tz, pz = sp * jy + cp * tz;
                const rx = cr * tx - sr * ty, ry = sr * tx + cr * ty;
                return [scale * rx, scale * (ch * ry - sh * pz) + pose.lift, scale * (sh * ry + ch * pz)];
            });
            foldAmount = fold;
            const nodes = fold ? points.map((p, i) => between(p, i === root ? STOP_DOT : STEM_TOP, fold)) : points;
            const foot = fold ? between(points[root], STEM_FOOT, fold) : points[root];
            const stepAt = (signalAge / 0.72) % (walk.length - 1), edge = Math.floor(stepAt);
            lamp = signal ? between(nodes[walk[edge]], nodes[walk[edge + 1]], stepAt - edge) : undefined;
            brightness = signal;

            depth.fill(-Infinity);
            nodes.forEach((p, i) => sphere(p, radius[i] * scale * (1 - fold) + 0.63 * fold, colored[i]));
            const stemRadius = 0.3 * scale * (1 - fold), lower = stemRadius + 0.40 * fold, upper = stemRadius + 0.63 * fold;
            if (fold) sphere(foot, lower, false);
            for (const [a, b] of model.bonds) {
                bond(a === root ? foot : nodes[a], b === root ? foot : nodes[b], a === root ? lower : upper, b === root ? lower : upper, colored[a], colored[b]);
            }

            const cell = ctx.canvas.width / grid;
            for (let ink = 0; ink < (lamp ? palette.length : 2); ink++) {
                ctx.fillStyle = ink === 0 && fold ? `color-mix(in srgb, ${baseInks[0]}, ${baseInks[1]} ${fold * 100}%)` : palette[ink];
                ctx.beginPath();
                for (let i = 0; i < depth.length; i++) {
                    if (depth[i] === -Infinity || inks[i] !== ink) continue;
                    const row = Math.floor(i / grid), r = dots[i] * cell;
                    const x = (i % grid + 0.5 + (row % 2) / 2) * cell, y = (row + 0.5) * cell;
                    ctx.moveTo(x + r, y); ctx.arc(x, y, r, 0, TAU);
                }
                ctx.fill();
            }
        };
    }

    const SPINS = 2, SPIN_SECONDS = 0.48 * SPINS;
    const REST = {
        idle:     { speed: 0.28, yaw:  0.00, pitch:  0.00, roll:  0.00, lift: 0.00, flex:  0.00 },
        thinking: { speed: 0,    yaw: -0.22, pitch:  0.17, roll: -0.08, lift: 0.04, flex:  0.08 },
        working:  { speed: 1.60, yaw:  0.20, pitch: -0.12, roll:  0.12, lift: 0.00, flex:  0.03 },
        waiting:  { speed: 0,    yaw: -0.72, pitch: -0.22, roll: -0.08, lift: -0.08, flex: -0.06 },
        blocked:  { speed: 0,    yaw:  0.65, pitch:  0.12, roll:  0.05, lift: 0.04, flex:  0.14 },
        done:     { speed: 0,    yaw:  0.35, pitch:  0.04, roll:  0.00, lift: 0.00, flex:  0.00 },
    };
    const pulse = (t, start, dur) => { const ph = (t - start) / dur; return ph <= 0 || ph >= 1 ? 0 : Math.sin(Math.PI * ph) ** 2; };
    function motionAt(state, t) {
        const pose = { ...REST[state] };
        if (state === 'idle') pose.lift += 0.06 * Math.sin(TAU * t / 6);
        if (state === 'working') { const w = pulse(t, 0, 0.28); pose.yaw -= 0.35 * w; pose.flex -= 0.15 * w; }
        if (state === 'waiting') { const b = pulse(t % 4.4, 0.4, 2.8); pose.pitch += 0.24 * b; pose.flex += 0.18 * b; pose.lift += 0.10 * b; }
        return pose;
    }
    const completionTurn = age => { const t = Math.min(1, age / SPIN_SECONDS); return SPINS * TAU * t * t * (3 - 2 * t); };

    function animator(look, seed, initial, size, color, dark) {
        const render = halftone(look, size, color, dark);
        const seedSteps = look === 'carbon' ? 144 : 64;
        const pose = { ...REST[initial] }, keys = Object.keys(pose);
        const start = (seed % seedSteps) * TAU / seedSteps;
        let turn = start, state = initial, fold = 0, signalAge = 0, signal = initial === 'thinking' ? 1 : 0;
        let age = initial === 'done' ? SPIN_SECONDS : 0;
        return (ctx, presence, dt, still) => {
            if (presence !== state) { if (presence === 'thinking') signalAge = 0; state = presence; age = 0; }
            const previousAge = age;
            if (!still) age += dt; else if (state === 'done') age = SPIN_SECONDS;
            const target = still ? REST[state] : motionAt(state, age);
            const blend = still ? 1 : 1 - Math.exp(-18 * dt);
            let morphing = false;
            for (const k of keys) {
                pose[k] += (target[k] - pose[k]) * blend;
                if (Math.abs(target[k] - pose[k]) < 0.001) pose[k] = target[k]; else morphing = true;
            }
            if (!still) {
                turn += dt * pose.speed;
                if (state === 'done') turn += completionTurn(age) - completionTurn(previousAge);
            }
            const blocked = state === 'blocked';
            fold = still ? Number(blocked) : Math.max(0, Math.min(1, fold + (blocked ? dt : -dt) / 0.46));
            const thinking = state === 'thinking';
            signal = still ? Number(thinking) : Math.max(0, Math.min(1, signal + (thinking ? dt : -dt) / 0.16));
            if (signal && !still) signalAge += dt;
            render(ctx, { ...pose, yaw: pose.yaw + (still ? start : turn) }, fold * fold * (3 - 2 * fold), signal, still ? 0 : signalAge);
            if (still || (blocked && fold === 1)) return false;
            return state !== 'done' || age < SPIN_SECONDS || morphing || fold > 0;
        };
    }

    const motion = matchMedia('(prefers-reduced-motion: reduce)');

    /// Draws one Atom into `canvas`, sized by CSS, and keeps it moving only while it is on screen.
    /// `size` is the CSS size the halftone grid is built for; the canvas may be drawn larger or smaller.
    function mount(canvas, { look = 'carbon', color, presence = 'idle', size, seed = 0, dark = true } = {}) {
        const ctx = canvas.getContext('2d');
        const paint = animator(look, seed, presence, size || canvas.clientWidth || 48, color && COLORS[color], dark);
        let state = presence, visible = true, frame = 0, last = 0;
        const draw = now => {
            frame = 0;
            if (!visible || document.hidden) { last = 0; return; }
            const dt = last ? Math.max(0, Math.min((now - last) / 1000, 0.05)) : 0;
            last = now;
            const px = Math.round(canvas.clientWidth * devicePixelRatio);
            if (!px) { last = 0; return; }
            if (canvas.width !== px || canvas.height !== px) canvas.width = canvas.height = px;
            ctx.clearRect(0, 0, px, px);
            if (paint(ctx, state, dt, motion.matches)) frame = requestAnimationFrame(draw); else last = 0;
        };
        const wake = () => { if (!frame) frame = requestAnimationFrame(draw); };
        const io = new IntersectionObserver(([e]) => { visible = e.isIntersecting; wake(); });
        io.observe(canvas);
        addEventListener('resize', wake);
        document.addEventListener('visibilitychange', wake);
        motion.addEventListener('change', wake);
        canvas.setAttribute('role', 'img');
        canvas.setAttribute('aria-hidden', 'true');
        return {
            get presence() { return state; },
            set(next) { state = next; canvas.dataset.presence = next; wake(); },
        };
    }

    window.AtomMolecule = { LOOKS: Object.keys(MODELS), COLORS, mount };
})();
