(() => {
    const modelContext = document.modelContext ?? navigator.modelContext;
    if (!modelContext?.registerTool) return;

    const pages = new Map([
        ["home", "/"],
        ["docs", "/docs"],
        ["changelog", "/changelog"],
        ["roadmap", "/roadmap"],
        ["font", "/font"],
    ]);
    const url = (path) => new URL(path, location.origin).href;
    const tools = [
        {
            name: "search_carbon_docs",
            description: "Find Carbon documentation by keyword. Returns matching guide titles, summaries, and Markdown URLs.",
            inputSchema: {
                type: "object",
                properties: { query: { type: "string", description: "Keywords such as remote access, worktrees, or installation.", minLength: 1, maxLength: 120 } },
                required: ["query"],
                additionalProperties: false,
            },
            annotations: { readOnlyHint: true },
            async execute(input, options) {
                const query = typeof input?.query === "string" ? input.query.trim().toLowerCase() : "";
                if (!query || query.length > 120) return { error: "Enter a query between 1 and 120 characters." };

                const signal = options?.signal;
                try {
                    const response = await fetch("/llms.txt", { signal });
                    if (!response.ok) return { error: "The Carbon documentation index is unavailable." };

                    const terms = query.split(/\s+/);
                    const index = await response.text();
                    const matches = index.matchAll(/^- \[([^\]]+)\]\(https:\/\/carbonhq\.sh(\/docs\/[a-z0-9/-]+\.md)\): (.+)$/gm);
                    const results = [...matches].map(([, title, path, summary]) => ({ title, summary, url: url(path) }));
                    return {
                        results: results.filter(({ title, summary }) => {
                            const text = `${title} ${summary}`.toLowerCase();
                            return terms.every((term) => text.includes(term));
                        }).slice(0, 10),
                    };
                } catch {
                    signal?.throwIfAborted();
                    return { error: "The Carbon documentation index is unavailable." };
                }
            },
        },
        {
            name: "open_carbon_page",
            description: "Open the Carbon homepage, documentation, changelog, roadmap, or Carbon Sans page in the current tab.",
            inputSchema: {
                type: "object",
                properties: { page: { type: "string", enum: [...pages.keys()], description: "The Carbon page to open." } },
                required: ["page"],
                additionalProperties: false,
            },
            execute(input) {
                const path = pages.get(input?.page);
                if (!path) return { error: "Choose home, docs, changelog, roadmap, or font." };
                const destination = url(path);
                if (location.href !== destination) location.assign(destination);
                return { url: destination };
            },
        },
        {
            name: "get_carbon_installation",
            description: "Get the Carbon macOS download link and the Linux server and CLI installation resources.",
            inputSchema: { type: "object", properties: {}, additionalProperties: false },
            annotations: { readOnlyHint: true },
            execute() {
                return {
                    macOS: { downloadUrl: url("/download/macos"), guideUrl: url("/docs/get-started/install") },
                    linux: { installerUrl: url("/install.sh"), guideUrl: url("/docs/server") },
                    cliGuideUrl: url("/docs/cli"),
                };
            },
        },
    ];

    let registration;
    function register() {
        registration = new AbortController();
        const { signal } = registration;
        const ready = Promise.all(tools.map(async (tool) => {
            try {
                await modelContext.registerTool(tool, { signal });
            } catch (error) {
                if (!signal.aborted) console.warn(`Could not register WebMCP tool ${tool.name}`, error);
            }
        }));
        modelContext.waitForToolsUntil?.(ready);
    }

    register();
    window.addEventListener("pagehide", () => registration.abort());
    window.addEventListener("pageshow", (event) => {
        if (event.persisted) register();
    });
})();
