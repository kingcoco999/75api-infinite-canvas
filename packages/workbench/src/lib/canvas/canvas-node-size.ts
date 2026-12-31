export function fitNodeSize(width: number, height: number, maxWidth = 640, maxHeight = 640, allowUpscale = false) {
    const w = Math.max(1, width);
    const h = Math.max(1, height);
    const scale = Math.min(allowUpscale ? Infinity : 1, maxWidth / w, maxHeight / h);
    return { width: w * scale, height: h * scale };
}

export function referenceWidth(sources: Iterable<{ width: number }>) {
    const widths = Array.from(sources, node => node.width).sort((a, b) => a - b);
    return Math.max(420, Math.min(960, widths[Math.floor(widths.length / 2)] ?? 640));
}

// Use reference width for portraits as well as landscapes. Wrap long shot lists
// instead of reducing the size of each video to fit one column.
export function videoGrid(frames: { width: number; height: number }[], unit: number, availableHeight: number) {
    const gap = Math.round(unit * 0.24);
    const stack = frames.reduce((sum, frame) => sum + frame.height + gap, 0);
    const columns = Math.max(1, Math.min(Math.ceil(Math.sqrt(frames.length)), Math.ceil(stack / (availableHeight + gap))));
    let x = 0, y = 0, rowHeight = 0;
    const boxes = frames.map(({ width, height }, i) => {
        if (i && i % columns === 0) {
            y += rowHeight + gap;
            x = rowHeight = 0;
        }
        const box = { x, y, width, height };
        x += width + gap;
        rowHeight = Math.max(rowHeight, height);
        return box;
    });
    return { boxes, height: y + rowHeight };
}

export function nodeSizeFromRatio(size: string, baseWidth: number, baseHeight: number) {
    const match = size?.match(/^(\d+)(?:x|:)(\d+)/);
    if (!match) return null;
    const width = Number(match[1]);
    const height = Number(match[2]);
    const ratio = width / Math.max(1, height);
    if (ratio < 0.25 || ratio > 4) return { width: baseWidth, height: baseHeight };
    return ratio >= baseWidth / baseHeight ? { width: baseWidth, height: baseWidth / ratio } : { width: baseHeight * ratio, height: baseHeight };
}
