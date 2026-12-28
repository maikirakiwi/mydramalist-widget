const { chromium } = require("playwright");
const path = require("path");

const ITEM_SELECTOR = ".mdlw-item-7QZz6e";
const HEADER_SELECTOR = ".mdlw-header-7QZz6e a";
const WIDGET_HEADER = "視聴中 / Currently Watching";
// MyDramaList sits behind a Cloudflare challenge that rejects the default
// "HeadlessChrome" user-agent, so every page must present a real browser UA.
const USER_AGENT =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
// The embedded widget script fetches the live list and rewrites the container;
// wait for that render to settle before reading or screenshotting.
const WIDGET_SCRIPT_URL = "https://mydramalist.com/widgets/7QZz6e/list_updates";
const SCRIPT_SETTLE_TIMEOUT_MS = 30000;
const SCRIPT_SETTLE_QUIET_MS = 1200;
const SCRIPT_SETTLE_POLL_MS = 250;

async function getNativeTitle(browser, url, displayTitle) {
    const detailPage = await browser.newPage({ userAgent: USER_AGENT });

    try {
        await detailPage.goto(url, {
            waitUntil: "domcontentloaded",
            timeout: 30000
        });

        const nativeTitle = await detailPage
            .locator('li:has(> b:text-is("Native Title:")) > a')
            .textContent({ timeout: 15000 });

        return nativeTitle.trim();
    } catch (error) {
        console.warn(
            `Could not load the native title for "${displayTitle}"; using the display title instead.`,
            error.message
        );

        return displayTitle;
    } finally {
        await detailPage.close();
    }
}

// Poll the widget container until its markup stops changing, so the script's
// render (items, or the empty "No updates available" state) is complete before
// we read or screenshot. Returns once the container has been stable for two
// consecutive reads spaced SCRIPT_SETTLE_QUIET_MS apart.
async function waitForWidgetSettle(page) {
    const container = page.locator(".mdlw-container-7QZz6e").first();

    const readMarkup = () =>
        container.evaluate((node) => node.innerHTML).catch(() => null);

    const deadline = Date.now() + SCRIPT_SETTLE_TIMEOUT_MS;
    let previous = await readMarkup();

    while (Date.now() < deadline) {
        await page.waitForTimeout(SCRIPT_SETTLE_POLL_MS);

        const current = await readMarkup();

        if (current !== null && current === previous) {
            await page.waitForTimeout(SCRIPT_SETTLE_QUIET_MS);

            const settled = await readMarkup();

            if (settled === current) {
                return;
            }
        }

        previous = current;
    }
}

(async () => {

    const browser = await chromium.launch({
        headless: true
    });

    const page = await browser.newPage({
        userAgent: USER_AGENT,
        deviceScaleFactor: 2,
        viewport: {
            width: 420,
            height: 1000
        }
    });

    // Let the embedded widget script fetch the live list and rewrite the
    // container, then wait until its output stops changing. With an empty
    // feed the script renders "No updates available"; with items it renders
    // them. Either way the container is the source of truth for the shot.
    const scriptRendered = page
        .waitForResponse((response) => response.url().startsWith(WIDGET_SCRIPT_URL), {
            timeout: SCRIPT_SETTLE_TIMEOUT_MS
        })
        .catch(() => null);

    await page.goto(
        "file://" + path.join(__dirname, "template.html")
    );

    await scriptRendered;
    await waitForWidgetSettle(page);

    const dramas = await page.locator(ITEM_SELECTOR).evaluateAll((items) =>
        items.map((item) => {
            const titleLink = item.querySelector(".mdlw-title-7QZz6e a");

            return {
                url: titleLink.href,
                displayTitle: titleLink.textContent.trim()
            };
        })
    );

    // An empty feed yields no items; there is nothing to enhance, and the
    // script's empty state is screenshotted as-is below.
    if (dramas.length > 0) {
        const titles = await Promise.all(
            dramas.map(async (drama) => ({
                ...drama,
                nativeTitle: await getNativeTitle(
                    browser,
                    drama.url,
                    drama.displayTitle
                )
            }))
        );

        await page.locator(ITEM_SELECTOR).evaluateAll((items, dramaTitles) => {
            items.forEach((item, index) => {
                const titleContainer = item.querySelector(".mdlw-title-7QZz6e");
                const titleLink = titleContainer.querySelector("a");
                const drama = dramaTitles[index];
                const subtitle = document.createElement("div");

                titleLink.textContent = drama.nativeTitle;
                titleLink.title = drama.nativeTitle;

                subtitle.className = "mdlw-subtitle-7QZz6e";
                subtitle.textContent = drama.displayTitle;
                titleContainer.appendChild(subtitle);
            });
        }, titles);
    }

    const notoFontsLoaded = await page.evaluate(async () => {
        const loadedFaces = await Promise.all([
            document.fonts.load('400 14px "Noto Sans"', "English"),
            document.fonts.load('600 14px "Noto Sans"', "English"),
            document.fonts.load('400 14px "Noto Sans JP"', "日本語"),
            document.fonts.load('600 14px "Noto Sans JP"', "日本語")
        ]);

        return loadedFaces.every((faces) => faces.length > 0);
    });

    if (!notoFontsLoaded) {
        throw new Error("Noto Sans fonts did not load before rendering.");
    }

    await page.locator(HEADER_SELECTOR).evaluate((headerLink, headerText) => {
        headerLink.textContent = headerText;
    }, WIDGET_HEADER);

    const widget = await page.locator("#capture");

    await widget.screenshot({
        path: path.join(__dirname, "..", "output", "watching.png")
    });

    await browser.close();

})();
