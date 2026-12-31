import type { CanvasProject } from "@workbench/stores/canvas/use-canvas-store";

export type CanvasGroup = {
    id: string;
    title: string;
    pages: CanvasProject[];
    recent: CanvasProject;
};

// 第一张画布沿用项目原有的文档。找不到所属项目的画布单独显示，仍可从列表打开。
export function groupCanvasPages(documents: CanvasProject[]) {
    const groups = new Map<string, CanvasGroup>();
    function addRoot(page: CanvasProject) {
        groups.set(page.id, { id: page.id, title: page.title, pages: [page], recent: page });
    }
    for (const page of documents) if (!page.canvasPage) addRoot(page);
    for (const page of documents) {
        if (!page.canvasPage) continue;
        const group = groups.get(page.canvasPage.rootId);
        if (!group || group.pages[0].canvasPage) {
            addRoot(page);
            continue;
        }
        group.pages.push(page);
        if (page.updatedAt > group.recent.updatedAt) group.recent = page;
    }
    for (const group of groups.values()) {
        group.pages.sort((a, b) => (a.canvasPage?.number ?? 1) - (b.canvasPage?.number ?? 1) || a.id.localeCompare(b.id));
    }
    return [...groups.values()].sort((a, b) => b.recent.updatedAt.localeCompare(a.recent.updatedAt));
}

export function canvasGroupFor(documents: CanvasProject[], id: string) {
    return groupCanvasPages(documents).find((group) => group.pages.some((page) => page.id === id));
}

export function canvasPageTitle(title: string, number: number) {
    return (title || "未命名画布") + " · 画布" + number;
}
