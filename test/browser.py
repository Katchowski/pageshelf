"""Optional UI regression on a disposable loopback library. Requires Playwright."""

import os
import secrets
import subprocess
import tempfile
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


def exercise(browser, url, key):
    context = browser.new_context(
        accept_downloads=True, viewport={"width": 1350, "height": 800}
    )
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda exc: errors.append(str(exc)))
    page.set_default_timeout(3500)
    page.goto(url)
    expect(page.get_by_role("button", name="Sign in")).to_be_visible(timeout=2500)
    auth = context.request.post(
        url + "/api/v1/session", headers={"Authorization": "Bearer " + key}
    )
    assert auth.status == 204
    page.reload()

    def button(name):
        return page.get_by_role("button", name=name, exact=True)

    expect(page.get_by_text("Your shelf is empty")).to_be_visible()
    page.locator("#upload").click()
    data = b'<!doctype html><title>Quartz</title><button onclick="this.textContent=42">Go</button>'
    page.locator("#file").set_input_files(
        {"name": "rocks.html", "mimeType": "text/html", "buffer": data}
    )
    expect(page.locator("#title")).to_have_value("Quartz")
    page.locator("#category").fill("Geology")
    page.route(
        "**/api/v1/pages",
        lambda route: route.fulfill(status=503, json={"error": "Retry upload."}),
        times=1,
    )
    button("Upload page").click()
    expect(page.get_by_text("Retry upload.")).to_be_visible()
    expect(page.locator("#category")).to_have_value("Geology")
    button("Upload page").click()
    expect(button("Open Quartz")).to_be_visible()
    expect(page.locator("#file")).to_have_value("")
    button("Open Quartz").click()
    doc = page.frame_locator("iframe")
    doc.get_by_text("Go").click()
    expect(doc.get_by_text("42")).to_be_visible()
    with page.expect_download() as info:
        page.locator("#download").click()
    assert info.value.path().read_bytes() == data
    button("Library").click()
    button("Star Quartz").click()
    expect(button("Unstar Quartz")).to_be_visible()
    page.reload()
    expect(button("Unstar Quartz")).to_be_visible()
    page.keyboard.press("/")
    expect(page.locator("#search")).to_be_focused()
    page.keyboard.type("zzz")
    expect(page.get_by_text("No matching pages")).to_be_visible()
    page.locator("#search").fill("rock geo")
    button("List view").click()
    button("Edit Quartz").click()
    page.locator("#category").fill("Minerals")
    button("Save changes").click()
    expect(page.locator("#editor")).not_to_be_visible()
    page.locator("#search").clear()
    page.get_by_role("navigation").get_by_text("Minerals").click()
    button("Edit Quartz").click()
    button("Delete").click()
    page.keyboard.press("Escape")
    expect(page.locator("#editor")).to_be_visible()
    button("Delete").click()
    button("Delete page").click()
    expect(page.get_by_text("Your shelf is empty")).to_be_visible()
    # A second writer can add content while this tab still shows an empty shelf.
    imported = context.request.post(
        url + "/api/v1/pages",
        headers={"Authorization": "Bearer " + key},
        data={
            "filename": "new.html",
            "title": "Imported",
            "category": "Tools",
            "html": data.decode(),
        },
    )
    assert imported.status == 201
    page.locator("#upload").click()
    page.locator("#file").set_input_files(
        {"name": "copy.html", "mimeType": "text/html", "buffer": data}
    )
    expect(page.locator("#title")).to_have_value("Quartz")
    page.locator("#category").fill("Geology")
    button("Upload page").click()
    expect(button("Open Imported")).to_be_visible()
    expect(page.locator("#message")).to_contain_text("already on the shelf")
    button("Sign out").click()
    expect(button("Sign in")).to_be_visible()
    assert not errors, errors
    context.close()
    print(
        "Browser flow passed: auth, upload, preview, download, favorite, search, edit, delete, logout"
    )


def responsive(browser):
    page = browser.new_page(reduced_motion="reduce", color_scheme="light")
    page.set_default_timeout(3000)
    page.context.set_offline(True)
    page.goto(Path("preview.html").resolve().as_uri())
    expect(page.locator("#shelf")).to_be_visible()
    assert (
        page.evaluate("getComputedStyle(document.documentElement).colorScheme")
        == "dark"
    )
    page.locator("#upload").click()
    for width in [320, 390, 650, 820, 1280, 1366]:
        page.set_viewport_size({"width": width, "height": 720})
        assert page.evaluate("document.documentElement.scrollWidth<=innerWidth"), width
        assert page.locator("#editor").evaluate(
            "(d)=>d.scrollWidth<=d.clientWidth+1"
        ), width
    page.keyboard.press("Escape")
    for title, category in [("C", "Tools"), ("B", "Guide"), ("A", "Tools")]:
        page.locator("#upload").click()
        page.locator("#file").set_input_files(
            {
                "name": title + ".html",
                "mimeType": "text/html",
                "buffer": f"<title>{title}</title>".encode(),
            }
        )
        expect(page.locator("#title")).to_have_value(title)
        page.locator("#category").fill(category)
        page.locator("#save").click()
    page.locator("#sort").select_option("category")
    assert page.locator(".sectionTitle").all_text_contents() == ["Guide", "Tools"]
    assert page.locator(".caption strong").all_text_contents() == ["B", "A", "C"]
    page.locator("#sort").select_option("title")
    assert page.locator(".caption strong").all_text_contents() == ["A", "B", "C"]
    page.locator("#upload").click()
    page.locator("#file").set_input_files(
        {"name": "long.html", "mimeType": "text/html", "buffer": b"<p>test</p>"}
    )
    expect(page.locator("#title")).to_have_value("long")
    page.locator("#category").fill("x" * 64)
    page.locator("#title").fill("y" * 160)
    page.locator("#save").click()
    page.evaluate("document.documentElement.style.fontSize='200%'")
    page.set_viewport_size({"width": 320, "height": 680})
    assert page.evaluate("document.documentElement.scrollWidth<=innerWidth"), (
        "large text"
    )
    page.close()
    print("Offline preview passed, including 320 px and dialog reflow")


if __name__ == "__main__":
    subprocess.run(["node", "build.mjs"], check=True)
    with tempfile.TemporaryDirectory() as directory, sync_playwright() as pw:
        key = secrets.token_hex(32)
        env = dict(
            os.environ,
            ADMIN_KEY=key,
            INGEST_KEY=secrets.token_hex(32),
            DATA_DIR=directory,
            HOST="127.0.0.1",
            PORT="0",
            SECURE_COOKIE="false",
        )
        server = subprocess.Popen(
            ["node", "server.mjs"], env=env, text=True, stdout=subprocess.PIPE
        )
        try:
            port = int(server.stdout.readline().split()[-1])
            browser = pw.chromium.launch()
            exercise(browser, f"http://127.0.0.1:{port}", key)
            responsive(browser)
            browser.close()
        finally:
            server.terminate()
            server.wait(10)
