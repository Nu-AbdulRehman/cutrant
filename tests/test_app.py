"""Runs the app in Chromium with a stand-in for Gemini. No API key needed."""
import base64
import functools
import io
import json
import threading
import wave
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parent.parent
SUMMARIES = {"short": "Short & sweet?", "standard": "Standard text", "detailed": "Detailed text"}
TRANSCRIPT = "Full transcript yaar"
IDEAS = [
    {"title": "Smart Plant Pot!", "body": "## Summary\n\nPaudon ke liye \u2013 \u067e\u0648\u062f\u0627"},
    {"title": "Bus Tracker", "body": "## Summary\n\nTracks buses"},
]


class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def sample_audio():
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(16000)
        w.writeframes(b"\0\0" * 16000)
    return {"name": "note.wav", "mimeType": "audio/wav", "buffer": buffer.getvalue()}


def main():
    server = ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(QuietHandler, directory=ROOT))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    url = f"http://localhost:{server.server_port}/"
    requests, page_errors, gemini = [], [], {"over_limit": False}
    files, repos = {}, []

    def fake_gemini(route):
        body = json.loads(route.request.post_data)
        requests.append(body)
        headers = {"access-control-allow-origin": "*"}
        if gemini["over_limit"]:
            return route.fulfill(status=429, headers=headers, json={"error": {"message": "quota"}})
        schema = body["generationConfig"].get("responseSchema", {}).get("type")
        text = {"OBJECT": json.dumps(SUMMARIES), "ARRAY": json.dumps(IDEAS)}.get(schema, TRANSCRIPT)
        route.fulfill(headers=headers, json={"candidates": [{"content": {"parts": [{"text": text}]}}]})

    def fake_github(route):
        headers = {"access-control-allow-origin": "*", "access-control-allow-headers": "*, authorization", "access-control-allow-methods": "PUT"}
        if route.request.method == "OPTIONS":
            return route.fulfill(status=204, headers=headers)
        if route.request.headers["authorization"] != "Bearer good":
            return route.fulfill(status=401, headers=headers, json={"message": "Bad credentials"})
        path = route.request.url.split("/contents/")[1]
        if path in files:  # what GitHub does when a file exists and no sha is sent
            return route.fulfill(status=422, headers=headers, json={"message": "Invalid request.\n\n\"sha\" wasn't supplied."})
        files[path] = base64.b64decode(json.loads(route.request.post_data)["content"]).decode()
        repos.append(route.request.url.split("/repos/")[1].split("/contents/")[0])
        route.fulfill(status=201, headers=headers, json={"content": {"html_url": f"https://github.com/me/ideas/blob/main/{path}"}})

    def sent_mime():
        return requests[0]["contents"][0]["parts"][0]["inlineData"]["mimeType"]

    with sync_playwright() as p:
        browser = p.chromium.launch(args=["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"])
        context = browser.new_context(permissions=["microphone"])
        context.route("https://generativelanguage.googleapis.com/**", fake_gemini)
        context.route("https://api.github.com/**", fake_github)
        context.route("https://wa.me/**", lambda r: r.fulfill(body="ok"))
        page = context.new_page()
        page.on("pageerror", lambda e: page_errors.append(str(e)))
        status = page.locator("#status")

        page.goto(url)
        page.evaluate("navigator.serviceWorker.ready.then(() => 1)")
        page.reload()

        # Sharing: the same form POST Android sends
        page.evaluate("""() => {
            const form = document.createElement('form');
            Object.assign(form, { id: 'share', method: 'POST', action: './share', enctype: 'multipart/form-data' });
            form.innerHTML = '<input type="file" name="audio">';
            document.body.append(form);
        }""")
        page.set_input_files("#share input", sample_audio())
        with page.expect_navigation():
            page.evaluate("document.getElementById('share').submit()")
        expect(status).to_contain_text("Voice note received")

        # Errors
        page.click("#convert")
        expect(status).to_contain_text("Add your Gemini API key")
        expect(page.locator("#key")).to_be_focused()
        page.fill("#key", "test-key")
        page.click("#close-settings")
        gemini["over_limit"] = True
        page.click("#convert")
        expect(status).to_contain_text("usage limit")
        gemini["over_limit"] = False

        # Converting
        requests.clear()
        page.click("#convert")
        expect(status).to_contain_text("Read it before")
        assert len(requests) == 2
        assert sent_mime() == "audio/wav"
        for tab, text in {**SUMMARIES, "transcript": TRANSCRIPT}.items():
            page.click(f"[data-tab={tab}]")
            expect(page.locator("#text")).to_have_value(text)

        expect(page.locator("#headline")).to_have_text("0:01 of talking, 3 words to read.")

        # Sending
        page.click("[data-tab=short]")
        with context.expect_page() as popup:
            page.click("#send")
        assert popup.value.url == "https://wa.me/?text=Short%20%26%20sweet%3F"
        popup.value.close()

        # Ideas: settings needed, bad token, saving, name clash, download
        page.click("#find-ideas")
        expect(page.locator("#idea-status")).to_contain_text("2 ideas found")
        first, second = page.locator(".idea").nth(0), page.locator(".idea").nth(1)
        first.locator(".save").click()
        expect(first.locator(".message")).to_contain_text("in Settings first")
        page.fill("#repo", "https://github.com/me/ideas/")
        page.fill("#token", "bad")
        page.click("#close-settings")
        first.locator(".save").click()
        expect(first.locator(".message")).to_contain_text("rejected the token")
        page.click("#open-settings")
        page.fill("#token", "good")
        page.click("#close-settings")
        first.locator(".save").click()
        expect(first.locator(".message")).to_contain_text("Saved.")
        expect(first.locator(".save")).to_be_disabled()
        assert set(repos) == {"me/ideas"} and len(files) == 1  # only the chosen idea was saved
        path, text = next(iter(files.items()))
        assert path.startswith("ideas/20") and path.endswith("-smart-plant-pot.md"), path
        assert text.startswith("# Smart Plant Pot!\n\n*Saved 20") and IDEAS[0]["body"] in text
        second.locator(".title").fill("Smart plant pot")
        second.locator(".save").click()
        expect(second.locator(".message")).to_contain_text("Saved.")
        assert path.replace(".md", "-2.md") in files and files[path] == text
        with page.expect_download() as download:
            second.locator(".download").click()
        assert download.value.suggested_filename.endswith("-smart-plant-pot.md")

        # Recording, and getting back to the last one
        page.click("#new")
        page.click("#last")
        expect(page.locator("#text")).to_have_value(SUMMARIES["short"])
        page.click("#new")
        page.click("#record")
        expect(page.locator("#headline")).to_have_text("0:01")
        page.click("#record")
        expect(status).to_contain_text("Recorded")
        expect(page.locator(".idea")).to_have_count(0)  # new audio clears old notes
        requests.clear()
        page.click("#convert")
        expect(status).to_contain_text("Read it before")
        assert sent_mime() == "audio/webm"

        # Audio and text survive a reload, and the app opens offline
        page.reload()
        expect(page.locator("#text")).to_have_value(SUMMARIES["standard"])
        server.shutdown()
        server.server_close()
        page.reload()
        expect(page.locator("h1")).to_have_text("CutRant")

        assert not page_errors, page_errors
        browser.close()
    print("All checks passed")


if __name__ == "__main__":
    main()
