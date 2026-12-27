# CutRant

Turn a long WhatsApp voice message into a text people will actually read.

Record in the app, or share a voice note to it from WhatsApp on Android. You get a full transcript and three summaries of different lengths, ready to edit and send. It handles Urdu and English mixed in the same message.

**[Open the app](https://YOUR-USERNAME.github.io/cutrant/)** (you'll need a [Gemini API key](https://aistudio.google.com))

<p>
  <img src="docs/record.png" width="30%" alt="Recording screen with a large timer and a stop button">
  <img src="docs/cut.png" width="30%" alt="Four versions shown as strips cut to the length of each message, with the message below">
  <img src="docs/idea.png" width="30%" alt="An idea note with Save to GitHub and Download buttons">
</p>

*Screenshots use sample text.*

## Why

<!-- Rewrite this in your own words. -->
I tend to go off on tangents, and my voice messages can run 10 to 20 minutes. That's tedious to listen to and hard to follow. This app lets me talk as long as I want and send only what matters.

## Features

| Version | What you get |
|---|---|
| **Short** | One or two sentences: the main point and what you need from the reader |
| **Standard** | A short paragraph with the main points and context |
| **Detailed** | Every distinct point, without the tangents |
| **Full** | The transcript, with Urdu in Roman Urdu |

- Turns project ideas into Markdown notes and saves the good ones to a GitHub repository
- Appears in Android's share menu once installed
- Writes in first person, in your own tone
- Can write the summaries in English, Roman Urdu or the mix you spoke
- Lets you correct the transcript and redo the summaries without transcribing again
- Shows how long each version is before you pick it
- Keeps your last recording and its text on the phone, so a failed request or closed app doesn't lose them

## How it works

```mermaid
flowchart LR
    A[WhatsApp voice note] -->|Android share menu| B[Service worker]
    B --> D[Audio saved on the phone]
    C[Record in the app] --> D
    D -->|Request 1| E[Transcript]
    E -->|Request 2| F[Short, Standard, Detailed]
    F --> G[Edit and send on WhatsApp]
    E -->|Optional request 3| H[Idea notes]
    H --> I[GitHub repository or .md download]
```

It's a static web app in plain HTML, CSS and JavaScript, with no framework, build step or server.

**Receiving shared files.** Android sends a shared file as a form POST, which static hosting can't handle. The service worker in `sw.js` intercepts that request on the phone, saves the audio and opens the app.

**Two requests instead of one.** Transcribing and summarising are separate, so you keep the transcript if the summary fails.

**Bring your own key.** Each user enters their own Gemini key, which is stored in their browser and sent only to Google. That avoids running a server, and no key is ever published in this repo.

**Saving ideas.** Notes go straight from the browser to GitHub's API, one commit per idea, as `ideas/YYYY-MM-DD-title.md`. If that file exists, the app adds a number instead of overwriting it.

## Set it up

1. Fork this repository.
2. In your fork, go to **Settings → Pages**, choose **Deploy from a branch**, then select `main` and `/ (root)`.
3. Open the Pages link in Chrome on Android, then choose **⋮ → Add to Home screen → Install**.
4. Paste your Gemini API key into the app's **Settings**.
5. In WhatsApp, long-press a voice note, tap **Share** and pick **CutRant**.

### Saving ideas to GitHub (optional)

1. Create a separate repository for your ideas, with a README so it isn't empty. Make it private unless you want your ideas public.
2. On GitHub, go to **Settings → Developer settings → Personal access tokens → Fine-grained tokens** and generate a token.
3. Under **Repository access**, choose **Only select repositories** and pick only your ideas repository.
4. Under **Permissions**, give **Contents** read and write access. Leave everything else off.
5. In the app's **Settings**, enter the repository as `username/repo` and paste the token.

Without this, you can still download each note as a `.md` file.

### Run it on a computer


```bash
python3 -m http.server 8000
```

Then open `http://localhost:8000`.

## Make it yours

The prompts are in [`prompt.js`](prompt.js). The rules in `tangentRules()` decide what counts as a tangent. They're written for rants about project ideas: dropped ideas keep one line with the reason, and future features count as part of the idea. Change them to fit what you talk about:

```js
return [
  "Keep separate ideas separate. Never merge two into one.",
  // add your own
];
```

`ideaSections()` in the same file sets the headings used in idea notes.

## Privacy

- Audio and text go from your phone to Google's Gemini API when you convert, redo summaries or create idea notes.
- On Gemini's free tier, Google may use that content to improve its products. The paid tier doesn't.
- Idea notes go to GitHub only when you tap **Save to GitHub**.
- Your key, token, last recording and its text stay in your browser. Clearing the site's data removes them.
- Other sites on the same `username.github.io` address can read that storage, so only publish code you trust there. If you lose your phone, revoke the token on GitHub.

## Limitations

- Sharing from WhatsApp needs Android and an installed copy of the app. Elsewhere, record or choose a file.
- Audio files can be up to 14 MB.
- The app has to stay open while recording.
- AI can mishear or leave things out, so read the message before you send it.

## Tests

The test runs the app in Chromium with stand-ins for Gemini and GitHub. It covers sharing, converting, sending, saving ideas, recording, errors and offline loading. It doesn't measure the quality of real transcripts.

```bash
pip install playwright
playwright install chromium
python3 tests/test_app.py
```

## Project files

```text
index.html             Page structure
style.css              Colors, type and layout
app.js                 Recording, Gemini requests and results
prompt.js              Transcription and summary prompts
github.js              Saving idea notes to GitHub
sw.js                  Share menu and offline support
manifest.webmanifest   Install and share settings
tests/test_app.py      Browser test
fonts/                 Anybody and Hanken Grotesk
docs/                  Screenshots and social preview
```

## License

[MIT](LICENSE). The fonts are under the SIL Open Font License; see [`fonts/`](fonts).
