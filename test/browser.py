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
    page.locator("#search").fill("quartz")
    for composing_key in ("Enter", "ArrowDown"):
        page.locator("#search").dispatch_event(
            "keydown", {"key": composing_key, "isComposing": True}
        )
        expect(page.locator("#reader")).to_be_hidden(timeout=1000)
        expect(page.locator("#search")).to_be_focused()
    page.locator("#search").press("ArrowDown")
    for composing_key in ("/", "ArrowUp"):
        button("Open Quartz").dispatch_event(
            "keydown", {"key": composing_key, "isComposing": True}
        )
        expect(button("Open Quartz")).to_be_focused()
    button("Open Quartz").press("ArrowUp")
    expect(page.locator("#search")).to_be_focused()
    page.locator("#search").press("Enter")
    expect(page.locator("#reader")).to_be_visible()
    assert "?page=" in page.url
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
    page.locator("#filter").select_option(label="Minerals")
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
    # The shelf is still interactive until sign-out completes.
    logout = []
    page.route("**/api/v1/session", logout.append, times=1)
    button("Sign out").click()
    button("Open Imported").click()
    expect(doc.get_by_text("Go")).to_be_visible()
    frame = page.frames[1]
    link = url + "/?page=" + imported.json()["id"]
    logout.pop().continue_()
    expect(button("Sign in")).to_be_visible()
    assert frame.is_detached(), page.title()
    expect(page).to_have_title("Pageshelf")
    expect(page).to_have_url(link)
    # Reauthenticate via the disposable API and use the same post-login render path.
    assert context.request.post(
        url + "/api/v1/session", headers={"Authorization": "Bearer " + key}
    ).ok
    page.evaluate("refresh()")
    expect(doc.get_by_text("Go")).to_be_visible()
    expect(page).to_have_title("Imported · Pageshelf")
    button("Library").click()
    button("Sign out").click()
    expect(button("Sign in")).to_be_visible()
    assert not errors, errors
    context.close()
    print(
        "Browser flow passed: auth, upload, preview, download, favorite, search, IME, edit, delete, logout race"
    )


def memory(browser, url, key):
    headers = {"Authorization": "Bearer " + key}
    html = """<!doctype html><title>Planner</title><body style="height:4000px">
    <input type=checkbox id=done><textarea id=notes></textarea>
    <input id=token><input type=password><input data-pageshelf-ignore>
    <select id=mode><option>Day<option>Night</select><details open><summary>More</summary></details>
    <output></output><button id=inc>Count</button><script>
    const result=document.querySelector('output');
    result.textContent=localStorage.getItem('n') || '0';
    inc.onclick=()=>{localStorage.n=Number(result.textContent)+1;result.textContent=localStorage.n;};
    </script>"""

    def open_link(link):
        tab = browser.new_page(permissions=["clipboard-read", "clipboard-write"])
        tab.set_default_timeout(3500)
        assert tab.request.post(url + "/api/v1/session", headers=headers).ok
        tab.goto(link)
        return tab, tab.frame_locator("iframe")

    def upload(title, content=html):
        with browser.new_context() as context:
            reply = context.request.post(
                url + "/api/v1/pages",
                headers=headers,
                data={
                    "title": title,
                    "category": "Test",
                    "filename": "test.html",
                    "html": content + title,
                },
            )
            assert reply.status == 201
            return reply.json()["id"]

    ident = upload("Plan A")
    link = url + "/?page=" + ident
    endpoint = url + "/api/v1/pages/" + ident + "/state"
    tab, doc = open_link(link)
    expect(doc.locator("output")).to_have_text("0")
    tab.locator("#copy").click()
    assert tab.evaluate("navigator.clipboard.readText()") == link
    doc.locator("#inc").click()
    doc.locator("#done").check()
    doc.locator("#token").fill("exclude-me")
    doc.locator("[data-pageshelf-ignore]").fill("exclude-me")
    doc.locator("#mode").press("ArrowDown")
    expect(doc.locator("#mode")).to_have_value("Night")
    doc.locator("summary").click()
    doc.locator("#notes").fill("Remember 水 </script>")
    doc.locator("body").evaluate("() => scrollTo(0,700)")
    expect(tab.locator("#memory")).to_have_text("Saved")
    tab.locator("#library").click()
    expect(tab.locator("#reader")).not_to_be_visible()
    assert "exclude-me" not in tab.request.get(endpoint).text()
    other, blank = open_link(url + "/?page=" + upload("Plan B"))
    expect(blank.locator("output")).to_have_text("0")
    expect(blank.locator("#done")).not_to_be_checked()
    other.close()
    second, restored = open_link(link)
    expect(restored.locator("output")).to_have_text("1")
    expect(restored.locator("#done")).to_be_checked()
    expect(restored.locator("#notes")).to_have_value("Remember 水 </script>")
    expect(restored.locator("#mode")).to_have_value("Night")
    expect(restored.locator("details")).not_to_have_attribute("open", "")
    assert second.frames[1].evaluate("scrollY") == 700
    assert second.frames[1].evaluate("self.origin") == "null"
    tab.goto(link)
    expect(doc.locator("output")).to_have_text("1")
    second.locator("#reset").click()
    second.locator("#clearProgress").click()
    expect(restored.locator("output")).to_have_text("0")
    expect(restored.locator("#done")).not_to_be_checked()
    doc.locator("#notes").fill("stale edit")
    expect(tab.locator("#memory")).to_contain_text("newer")
    assert tab.request.get(endpoint).json()["state"] == {}
    tab.close()
    restored.locator("#notes").fill("last edit")
    second.locator("#library").click()
    expect(second.locator("#reader")).not_to_be_visible()
    assert "last edit" in second.request.get(endpoint).text()
    second.goto(link)
    expect(restored.locator("#notes")).to_have_value("last edit")
    second.route("**/state", lambda route: route.fulfill(status=503), times=1)
    restored.locator("#notes").fill("retry edit")
    expect(second.locator("#retry")).to_be_visible()
    second.once("dialog", lambda dialog: dialog.dismiss())
    second.locator("#library").click()
    expect(second.locator("#retry")).to_be_enabled()
    restored.locator("#done").check()
    second.locator("#retry").click()
    expect(second.locator("#memory")).to_have_text("Saved")
    assert "retry edit" in second.request.get(endpoint).text()
    # A document can reload itself without the surrounding reader reloading.
    second.frames[1].evaluate("location.reload()")
    expect(restored.locator("#notes")).to_have_value("retry edit")
    expect(restored.locator("#done")).to_be_checked()
    restored.locator("#notes").fill("frame reload")
    second.locator("#library").click()
    expect(second.locator("#reader")).not_to_be_visible()
    assert "frame reload" in second.request.get(endpoint).text()
    second.close()
    print(
        "Memory passed: link, storage, controls, scroll, isolation, conflict, reset, flush, cancel, retry"
    )
    continuous_writes(url, open_link, upload)


def continuous_writes(url, open_link, upload):
    counter = upload(
        "Counter",
        """<!doctype html><output>Idle</output>
    <button onclick="start(50)">Fast</button><button onclick="start(250)">Slow</button>
    <script>
    function start(ms) {
      let n = Number(localStorage.n || 0);
      setInterval(() => document.querySelector('output').textContent = localStorage.n = ++n, ms);
    }
    </script>""",
    )
    link = url + "/?page=" + counter
    endpoint = url + "/api/v1/pages/" + counter + "/state"

    def saved(tab):
        return tab.request.get(endpoint).json()["state"]

    tab, doc = open_link(link)
    with tab.expect_response(endpoint):
        doc.get_by_text("Fast").click()
    with tab.expect_response(endpoint):
        previous = int(saved(tab)["storage"]["n"])
    assert int(saved(tab)["storage"]["n"]) > previous > 0
    tab.locator("#library").click()
    expect(tab.locator("#reader")).to_be_hidden()
    tab.close()

    # Back during a failed reset must not discard the reader or its newer edits.
    tab, doc = open_link(url)
    tab.get_by_role("button", name="Open Counter").click()
    held = []
    tab.route(endpoint, held.append, times=1)
    tab.locator("#reset").click()
    with tab.expect_request(endpoint):
        tab.locator("#clearProgress").click()
    doc.locator("output").evaluate("() => localStorage.n = '100'")
    tab.go_back()
    expect(tab).to_have_url(url + "/")
    held.pop().fulfill(status=503)
    expect(tab.locator("#resetDialog .error")).to_contain_text("Save failed")
    expect(tab).to_have_url(link, timeout=1500)
    tab.keyboard.press("Escape")
    expect(tab.locator("#memory")).to_have_text("Saved")
    assert saved(tab)["storage"]["n"] == "100"
    tab.close()

    # Don't start a second flush or reset against the same revision while leaving.
    stale, _ = open_link(link)
    expect(stale.locator("#memory")).to_have_text("Restored")
    tab, doc = open_link(link)
    held = []
    tab.route(endpoint, held.append, times=1)
    with tab.expect_request(endpoint):
        doc.locator("output").evaluate("() => localStorage.n = '101'")
    tab.locator("#library").click()
    expect(tab.locator("#reset")).to_be_disabled(timeout=1500)
    held.pop().continue_()
    expect(tab.locator("#reader")).to_be_hidden()
    tab.close()
    stale.locator("#reset").click()
    stale.locator("#clearProgress").click()
    expect(stale.locator("#resetDialog .error")).to_contain_text("newer")
    stale.keyboard.press("Escape")
    expect(stale.locator("#memory")).to_contain_text("newer", timeout=1500)
    expect(stale.locator("#reset")).to_be_disabled()
    assert saved(stale)["storage"]["n"] == "101"
    stale.close()

    for action in ("library", "reset"):
        tab, doc = open_link(link)
        # Delay real PUT responses while the sandbox keeps sending newer snapshots.
        tab.evaluate("""() => {
          const send = window.fetch;
          window.fetch = async (url, options) => {
            const response = await send(url, options);
            if (options?.method === 'PUT') await new Promise(done => setTimeout(done, 500));
            return response;
          };
        }""")
        with tab.expect_request(endpoint) as pending:
            doc.get_by_text("Slow").click()
        first = pending.value.post_data_json["state"]["storage"]["n"]
        expect(doc.locator("output")).not_to_have_text(first)
        tab.locator("#" + action).click()
        if action == "reset":
            tab.locator("#clearProgress").click()
            expect(tab.locator("#resetDialog")).to_be_hidden(timeout=3500)
            expect(doc.locator("output")).to_have_text("Idle")
            assert saved(tab) == {}
        else:
            expect(tab.locator("#reader")).to_be_hidden(timeout=3500)
            assert int(saved(tab)["storage"]["n"]) > int(first)
        tab.close()
    print(
        "Continuous writes passed: autosave, slow PUT, Library, reset, Back, stale reset"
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
    page.get_by_role("button", name="Star C", exact=True).click()
    assert page.locator(".caption strong").all_text_contents() == ["C", "A", "B"]
    page.locator("#favorites").click()
    assert page.locator(".caption strong").all_text_contents() == ["C"]
    page.locator("#favorites").click()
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
            memory(browser, f"http://127.0.0.1:{port}", key)
            responsive(browser)
            browser.close()
        finally:
            server.terminate()
            server.wait(10)
