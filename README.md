# AudioClean

Removes noise from speech and other audio recordings and masters them to a clean, even level.
Your audio never leaves your computer. Bulk files, progress per stage, before and after player, command line.

There are two versions:
- **Desktop app** (this folder). Three modes, best quality. Needs the setup below. Runs in the browser or in its own window.
- **Browser version** (`client/`). One mode (Fast), no install. See `client/README.md`.

## Requirements

| Need | Why | Install |
|---|---|---|
| Python 3.9 or newer | runs the setup and start scripts | python.org, or your package manager |
| `uv` **or** Python 3.10 to 3.12 | makes the two environments. The models need Python 3.10 to 3.12. `uv` downloads the right Python for you | macOS: `brew install uv`. Windows: `winget install astral-sh.uv`. Linux: `pip install uv` |
| `ffmpeg` and `ffprobe` in PATH | reads and writes audio | macOS: `brew install ffmpeg`. Windows: `winget install Gyan.FFmpeg`. Linux: `sudo apt install ffmpeg` |
| About 6 GB free disk | environments (about 4 GB), models (210 MB for Quality and Studio) | |
| Internet, first run only | downloads packages and models | |

## Install and run

All commands run in the project folder. They are the same on macOS, Linux and Windows.

1. Install the requirements above. Open a **new** terminal afterwards, so the PATH is updated.
2. Run the setup once:

       python setup.py

   On Linux or Windows without an NVIDIA GPU, add `--cpu` for a smaller download: `python setup.py --cpu`.
   On Windows use `py setup.py` if `python` is not found.
3. Start the app:

       python run.py

   It opens `http://127.0.0.1:8765`. Use `--port 9000` to change the port and `--no-browser` to keep the browser closed.
4. Drop files in the window. Results go to the `output/` folder.

On macOS and Linux, `./setup.sh`, `./run.sh` and `./lc` are shortcuts for the same Python scripts.

## Desktop app (own window)

Runs the server inside the app and opens the UI in a native window, with its own Dock or taskbar icon.

    python app.py                    # open the window now
    python tools/make_app.py         # build a double-click launcher in dist/
    python tools/make_app.py --install   # also copy it to Applications (macOS) or the app menu (Linux)

- **macOS:** `dist/AudioClean.app`. Drag it to Applications, or use `--install`.
- **Windows:** `dist/AudioClean.vbs` starts the app with no console window. Right-click it, Send to, Desktop (create shortcut).
- **Linux:** `dist/audioclean.desktop`.
- The launcher points at this project folder and its environments. Build it again if you move the folder. It is not a copy of Python and the models, so keep the folder.
- A window asks before closing while a file is processing. It uses a free port, so it can run beside `python run.py`.
- Linux needs a web view library for pywebview, for example `sudo apt install python3-gi gir1.2-webkit2-4.1`, or run `pip install "pywebview[qt]"` in `.venv`. Not tested.

## Browser version (offline, installable)

`client/` is a second, smaller app that runs fully in the browser, with Fast mode only. It works offline after the first visit and installs as an app. See `client/README.md`.

## Command line

Same engines, no browser. Output is MP3 with a timestamp in the name.

    python cli.py recording.mp3                         # one file, Quality mode, saved in output/
    python cli.py ~/Recordings -r                        # a folder and its subfolders
    python cli.py a.mp3 b.m4a -m fast -o ~/Clean       # Fast mode, custom output folder
    python cli.py ~/Recordings -o same --skip-existing   # write next to each input, skip done files
    python cli.py ~/Recordings -n                        # dry run: list the files only

Options: `-m fast|quality|studio`, `-s 30..100` noise strength, `-l -16` loudness target, `--no-normalize`,
`--shorten-pauses`, `-o DIR|same`, `-r`, `--skip-existing`, `-n`. The exit code is 1 if any file failed.
`python cli.py` runs itself inside the project environment, so you do not need to activate anything.
Shortcuts: `./lc ...` (macOS, Linux) and `lc ...` (Windows, `lc.cmd`). To run it from any folder on macOS or Linux:
`ln -s "$PWD/lc" ~/.local/bin/lc`. On Windows, add the project folder to PATH.

## Platform status

- **macOS on Apple Silicon:** built and tested here.
- **Linux and Windows:** the code uses no OS-specific calls (paths, folder opening, ffmpeg lookup and text encoding are handled for each OS). It was **not run** on these systems. If a package fails to install, run `python setup.py` again and read the first error.
- **GPU:** Quality uses the GPU when PyTorch finds one (Apple GPU or NVIDIA). Studio uses the same model as Quality, plus a short CPU polish step.

## Troubleshooting

- `ffmpeg not found`: install it, then open a new terminal. Check with `ffmpeg -version`.
- `Need either uv or Python 3.10 to 3.12`: install `uv` (see the table).
- `Run setup first`: run `python setup.py`.
- Port in use: `python run.py --port 9000`.
- A mode shows as missing in the app: check `http://127.0.0.1:8765/api/health`. It lists the engines and cached models.

## Modes (measured on an M1 Pro, 45 min recording)

| Mode | Engine | Speed |
|---|---|---|
| Fast | DeepFilterNet3 | 45 min recording in about 4.5 min |
| Quality | MossFormer2 SE 48k | about 6 min per hour of audio |
| Studio | MossFormer2 SE, then a gentle polish (second noise pass, de-esser, small presence lift) | about 8 min per hour of audio |

Studio adds no invented sound. An earlier version used a voice-restore model. It added hiss and sharp s sounds on old recordings, so I removed it.
Studio and Quality need a 210 MB model download on first use.

## Output and strength

- Output is MP3 (LAME V0, the highest VBR quality, 48 kHz mono).
- Noise strength 100% is the cleanest. A lower value brings back the original voice only while speech plays, so pauses stay clean.
- Measured on a sample recording: pause floor in Fast at 90% with the old plain blend was -47 dB. Quality at 100% gives -93 dB.

## Player and options

- **Playback speed:** 0.75x to 2x, pitch stays the same. Keys `[` and `]`.
- **Shorten long pauses (processing):** pauses over 0.7 s become 0.4 s in the MP3. The player keeps the original and the cleaned audio in sync with a time map.
- **Skip pauses (player):** jumps over pauses while you listen. Key `S`.
- **Sample test:** cuts a 30, 60 or 90 s clip from the middle and runs Fast, Quality and Studio on it. Compare the original and all three modes with keys `1` to `4`. Sample results go to `output/samples/`.
- **Pick a part:** in "What to process", choose Pick a part. After you add a file, a window shows its waveform. Drag to choose a start and end, drag the edges to trim, scroll to zoom, or type exact times. Play the part in a loop before you process it. Only the part is cleaned and saved. The file name has the range, for example `name_part_02m10s-05m30s_quality_clean_...mp3`. Use Process a part on a finished file to choose another range. The web app can run the part in one or more modes. The browser version runs Fast.
- **Better A/B:** the compare window has a Loop key (`L`). Drag on the waveform to loop one section. A part card has Run again. It runs the same clip with new settings or other modes, and the new result joins the same compare window (keys `1` to `9`). The browser version plays a part against the same part of the original, with Loop on by default.
- **Settings panel:** the settings sit in sections (Engine, Loudness, Pauses, What to process). Each section shows its current value when closed. A bar above the drop zone lists the settings that new files will use, with an Edit settings key. The Preset list has built-in presets. Use Save as preset to keep your own. Reset restores the defaults. All lists use one themed dropdown that follows the chosen theme.
- **Output formats:** in Save as, tick one or more formats: MP3, M4A (AAC), FLAC, WAV and Opus. Each file saves in every ticked format, and the card has a download key for each. The first tick is the main format. The web app makes all five. The browser version makes MP3, FLAC and WAV. WAV is 16-bit mono at 48 kHz. Opus is 96 kbps. In the CLI, one run still writes MP3.
- **Themes:** the Theme key in the header opens a menu with 12 themes and Auto (follows the system): Studio light, Studio dark, Midnight blue, Amber terminal, Forest green, Paper cream, Synthwave, Brutalist, Aurora glass, Retro 95, Blueprint and High contrast. Each theme changes the colors and the shape of the keys and panels.
- **Layout options:** the same menu has three switches that work with every theme. Density (Roomy or Compact), Layout (Side panel or Stacked, with the drop zone on top) and Key size (Normal or Large, for touch). All choices are saved. Both the app and the browser version have them. The code is in `themes.css` and `themes.js` (one copy in `web/`, one in `client/`).

## Pipeline

decode (48 kHz mono, 60 Hz high-pass) -> denoise -> polish (Studio only) ->
master (light compression, two-pass loudness normalization, true-peak limit) -> analyze
(waveforms, spectrograms, loudness).

## Layout

- `server/` FastAPI app. `jobs.py` is the queue and state, `pipeline.py` runs the stages, `media.py` wraps ffmpeg.
- `workers/` one process per engine. They print `PROGRESS <0..1>` lines. A cancel kills the process.
- `web/` plain HTML, CSS and JS. No build step. `client/` is the browser-only version.
- `app.py` native window, `tools/` icon and launcher builders, `assets/` icon source.
- `setup.py`, `run.py`, `cli.py` cross-platform launchers (`.sh` and `lc.cmd` files are shortcuts).
- `data/` job state and working files. `checkpoints/` model files. Workers must run from the project root, because ClearerVoice resolves `checkpoints/` from the current folder.

## Notes

- Two environments: DeepFilterNet needs torch 2.2 and ClearerVoice needs a newer torch.
- The SR model fails on the Apple GPU (no float64), so it runs on the CPU. The GPU was not faster in a test.
- Jobs stay in `data/jobs.json`. A job that was running when the app closed shows as "interrupted" and can be retried.
- Mutating API calls need the header `X-LC: 1`. A web page on another site cannot send it.
