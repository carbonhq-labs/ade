const BLUE = [138, 154, 255];
const INK = [12, 12, 13];
const DURATION = 1400;

/** @param {HTMLCanvasElement} canvas */
export function mountFooterWordmark(canvas) {
    const footer = canvas.closest('footer');
    const ctx = canvas.getContext('2d');
    const mask = document.createElement('canvas');
    const maskCtx = mask.getContext('2d', { willReadFrequently: true });
    if (!footer || !ctx || !maskCtx) return;

    const image = new Image();
    const motion = matchMedia('(prefers-reduced-motion: reduce)');
    let rows = [];
    let width = 0;
    let height = 0;
    let dpr = 0;
    let progress = 0;
    let frame = 0;
    let visible = false;
    let started = false;

    function draw() {
        ctx.clearRect(0, 0, width, height);
        for (const { dots, y, v, color } of rows) {
            const growth = Math.min(1, Math.max(0, progress * 1.6 - (1 - v) * .6));
            ctx.fillStyle = color;
            ctx.beginPath();
            for (const { x, radius } of dots) {
                const r = radius * growth;
                if (r <= .3) continue;
                ctx.moveTo(x + r, y);
                ctx.arc(x, y, r, 0, Math.PI * 2);
            }
            ctx.fill();
        }
    }

    function measure() {
        const nextWidth = canvas.clientWidth;
        const nextDpr = Math.min(2, devicePixelRatio || 1);
        if (!nextWidth || (nextWidth === width && nextDpr === dpr)) return;
        width = nextWidth;
        height = Math.round(width * image.naturalHeight / image.naturalWidth);
        dpr = nextDpr;
        canvas.width = Math.round(width * dpr);
        canvas.height = Math.round(height * dpr);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

        mask.width = width;
        mask.height = height;
        maskCtx.drawImage(image, 0, 0, width, height);
        const alpha = maskCtx.getImageData(0, 0, width, height).data;
        const cell = Math.max(5, width / 210);
        const columns = Math.ceil(width / cell);
        const rowCount = Math.ceil(height / cell);
        rows = Array.from({ length: rowCount }, (_, j) => {
            const v = (j + .5) / rowCount;
            const y = (j + .5) * cell;
            const channels = BLUE.map((c, i) => Math.round(c + (INK[i] - c) * Math.min(1, v * 1.25)));
            const dots = [];
            for (let i = 0; i < columns; i++) {
                const x = (i + .5 + (j % 2) * .5) * cell;
                const a = alpha[(Math.min(height - 1, Math.floor(y)) * width + Math.min(width - 1, Math.floor(x))) * 4 + 3] / 255;
                if (a) dots.push({ x, radius: cell * .56 * Math.sqrt(a * (.18 + .9 * v)) });
            }
            return { dots, y, v, color: `rgb(${channels.join(',')})` };
        });

        const hasInk = x => {
            for (let y = 0; y < height; y += 2) if (alpha[(y * width + x) * 4 + 3] > 40) return true;
            return false;
        };
        let left = 0;
        let right = width - 1;
        while (left < width && !hasInk(left)) left++;
        while (right > left && !hasInk(right)) right--;
        footer.style.setProperty('--wm-l', `${left}px`);
        footer.style.setProperty('--wm-r', `${width - 1 - right}px`);
        draw();
    }

    function start() {
        if (!visible || !image.naturalWidth || started) return;
        started = true;
        intersection.disconnect();
        if (motion.matches) progress = 1;
        measure();
        resize.observe(canvas);
        if (progress === 1) return;

        const startTime = performance.now();
        function step(now) {
            const elapsed = Math.min(1, (now - startTime) / DURATION);
            progress = 1 - (1 - elapsed) ** 3;
            draw();
            frame = elapsed < 1 ? requestAnimationFrame(step) : 0;
        }
        frame = requestAnimationFrame(step);
    }

    const resize = new ResizeObserver(measure);
    const intersection = new IntersectionObserver(([entry]) => {
        visible = entry.isIntersecting;
        start();
    }, { threshold: .25 });
    intersection.observe(canvas);
    image.addEventListener('load', start, { once: true });
    // Sampling the finished halftone again would drop dots as the footer resizes.
    image.src = '/design-proposals/carbon-for-designers/footer-mask.svg';

    return () => {
        image.removeEventListener('load', start);
        intersection.disconnect();
        resize.disconnect();
        cancelAnimationFrame(frame);
    };
}
