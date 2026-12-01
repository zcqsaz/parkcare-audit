"""Make the ParkCare Audit demo from the real captures in release/capture.

Usage: python release/make_demo.py --check
       python release/make_demo.py --check-audio
       python release/make_demo.py --render

Requires FFmpeg (with libass), Pillow, and edge-tts. The render includes English
open captions and also exports the same timings as a separate SRT.
"""

import argparse
import asyncio
import csv
import difflib
import json
import math
import re
import subprocess
import tempfile
import textwrap
from dataclasses import dataclass
from pathlib import Path
from shutil import copyfile

import edge_tts
from PIL import Image, ImageDraw, ImageFont, ImageOps


HERE = Path(__file__).resolve().parent
CAPTURE = HERE / "capture"
STEM = "ParkCare-Audit-demo"
SIZE = (1920, 1080)
FPS = 24
VOICE = "en-US-AvaMultilingualNeural"
LEAD = 0.25
PINE = "#163029"
PAPER = "#F5F2EA"
SURFACE = "#FCFBF8"
LEGEND = "#BCD3C6"
MUTED = "#586B64"
LINE = "#DCD7C9"


@dataclass(frozen=True)
class Focus:
    cue: int
    crop: tuple[int, int, int, int]
    heading: str
    facts: tuple[tuple[str, str], ...]


@dataclass(frozen=True)
class Scene:
    capture: str
    section: str
    detail: str
    seconds: int
    captions: tuple[str, ...]
    focus: Focus | None = None


SCENES = (
    Scene("01-dashboard", "Plan the next field check", "NYC Parks inspection records", 24, (
        "When a park restroom is closed or a changing table is missing,",
        "caregivers have to improvise.",
        "ParkCare Audit helps facilities coordinators choose which rooms to verify on their next visit.",
        "The map and room list bring together 16,001 inspections",
        "for 905 women’s restrooms across 857 inspection areas.",
        "Let’s start at McCarren Park.",
    ), Focus(3, (334, 260, 866, 705), "NYC Parks snapshot", (
        ("16,001", "Room inspections"), ("905", "Women’s restrooms"), ("857", "Inspection areas"),
    ))),
    Scene("02-mccarren-w1", "McCarren Park", "B058-ZN03  /  Station 1 · W1", 9, (
        "At this McCarren inspection area, both rooms were inspected on June 13, 2026.",
        "Station 1, room W1, recorded one changing table.",
    )),
    Scene("03-mccarren-w2", "McCarren Park", "B058-ZN03  /  Station 2 · W2", 8, (
        "Station 2, room W2, recorded zero on the same day.",
        "One map point marks the area. Each room keeps its own record.",
    )),
    Scene("04-mccarren-history", "McCarren Park", "Station 2 · W2  /  Inspection history", 13, (
        "Open W2’s history to see what inspectors recorded on past visits.",
        "W2 was marked closed in an older record and later reopened with zero tables.",
        "W2 goes on the field checklist.",
    ), Focus(1, (886, 386, 1211, 642), "Room W2 history", (
        ("16 visits", "Recorded for this room"), ("May 28, 2026", "Status changed to open, no table"),
    ))),
    Scene("05-bendheim", "Bendheim Playground", "Incomplete record  /  Station 1 · W1", 25, (
        "At Bendheim, I filter for incomplete records.",
        "The July 30, 2026, inspection says room W1 was open,",
        "but the changing table count was left blank.",
        "ParkCare displays ‘Not recorded’ and keeps older observations in the history.",
        "W1 goes on the checklist so staff can check the room and count usable tables.",
    ), Focus(2, (880, 264, 1221, 590), "Bendheim Playground", (
        ("Not recorded", "Changing table count"), ("July 30, 2026", "Latest observation"),
    ))),
    Scene("06-fort-greene", "Fort Greene Park", "Older than 730 days  /  Station 2 · W2", 24, (
        "Now I search for Fort Greene and filter for inspections older than 730 days.",
        "The most recent visit on file for station 2, room W2, was May 25, 2019.",
        "There’s a table count on file, but the date gives us a reason to check again.",
        "This room goes on the checklist too.",
    ), Focus(1, (880, 264, 1221, 709), "Fort Greene Park", (
        ("May 25, 2019", "Latest observation for room W2"), ("730 days", "Observation age filter"),
    ))),
    Scene("07-checklist", "Field verification checklist", "3 rooms selected", 13, (
        "The checklist now has three rooms to verify",
        "for a recorded zero, a missing count, and an older inspection.",
        "I’ll download the checklist as a CSV for the field team.",
    ), Focus(2, (797, 2, 1248, 474), "Field checklist", (
        ("3 rooms", "Selected for field verification"), ("CSV export", "Ready for the next visit"),
    ))),
    Scene("08-csv", "Checklist export", "Recorded facts and fields for the next visit", 17, (
        "The CSV preserves the room identifiers and recorded inspection dates.",
        "Four fields are blank for the next visit",
        "so staff can enter the date, door status, working table count, and notes.",
    )),
    Scene("07-checklist", "ParkCare Audit", "Yizhou Zhang  /  InnovateHER entrant", 7, (
        "ParkCare Audit turns dated inspections into a practical list for the next field visit.",
    )),
)

FIELD_COLUMNS = ("Field_Visit_Date", "Field_Door_Status", "Field_Actual_Table_Count", "Field_Notes")
EXPECTED_EXPORT = {
    ("B058-ZN03", "2", "W2", "2026-06-13"),
    ("M010-195", "1", "W1", "2026-07-30"),
    ("B032-ZN01", "2", "W2", "2019-05-25"),
}


def ffmpeg(*args, cwd=None):
    subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", *args], check=True, cwd=cwd)


def duration(path):
    result = subprocess.check_output([
        "ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "json", str(path),
    ], text=True)
    return float(json.loads(result)["format"]["duration"])


def say(text):
    text = text.replace("16,001", "sixteen thousand and one").replace("905", "nine hundred and five")
    text = text.replace("857", "eight hundred and fifty-seven").replace("730", "seven hundred and thirty")
    text = text.replace("June 13, 2026", "June thirteenth, twenty twenty-six")
    text = text.replace("July 30, 2026", "July thirtieth, twenty twenty-six")
    text = text.replace("May 25, 2019", "May twenty-fifth, twenty nineteen")
    text = text.replace("W1", "W one").replace("W2", "W two").replace("CSV", "C S V")
    return text.replace("McCarren", "McCarran")


def words(value):
    return re.findall(r"[a-z0-9]+", value.lower().replace("’", "'").replace("'", ""))


async def narrate(scene, path):
    phrases = [say(caption) for caption in scene.captions]
    raw_words = []
    word_times = []
    with path.open("wb") as output:
        async for chunk in edge_tts.Communicate(
            " ".join(phrases), VOICE, rate="-5%", boundary="WordBoundary",
        ).stream():
            if chunk["type"] == "audio":
                output.write(chunk["data"])
            elif chunk["type"] == "WordBoundary":
                begin = chunk["offset"] / 10_000_000
                end = begin + chunk["duration"] / 10_000_000
                for word in words(chunk["text"]):
                    raw_words.append(word)
                    word_times.append((begin, end))

    spoken = words(" ".join(phrases))
    matched = {}
    for start, heard, size in difflib.SequenceMatcher(a=spoken, b=raw_words, autojunk=False).get_matching_blocks():
        matched.update((start + index, heard + index) for index in range(size))

    cues = []
    offset = 0
    for phrase, text in zip(phrases, scene.captions):
        end = offset + len(words(phrase))
        offsets = [matched[index] for index in range(offset, end) if index in matched]
        if not offsets:
            raise RuntimeError(f"Could not align caption {text!r} in {scene.section!r}")
        cues.append((word_times[offsets[0]][0], word_times[offsets[-1]][1], text))
        offset = end
    return cues


def timestamp(seconds):
    millis = round(seconds * 1000)
    return f"{millis // 3600000:02}:{millis // 60000 % 60:02}:{millis // 1000 % 60:02},{millis % 1000:03}"


def write_subtitles(path, captions):
    blocks = []
    for index, (start, end, text) in enumerate(captions):
        next_start = captions[index + 1][0] if index + 1 < len(captions) else end + 1
        readable_end = min(max(end + 0.18, start + 1.1), next_start - 0.035)
        lines = textwrap.fill(text, width=67, break_long_words=False, break_on_hyphens=False)
        blocks.append(f"{index + 1}\n{timestamp(start)} --> {timestamp(readable_end)}\n{lines}")
    path.write_text("\n\n".join(blocks) + "\n", encoding="utf-8")


def typeface(size, name="segoeui.ttf"):
    return ImageFont.truetype(str(Path("C:/Windows/Fonts") / name), size)


def verify_export(path):
    with path.open(encoding="utf-8-sig", newline="") as source:
        expected = csv.DictReader(source)
        rows = list(expected)
    signature = {tuple(row[field] for field in (
        "Recorded_Area_ID", "Recorded_Station", "Recorded_Room", "Recorded_Latest_Date",
    )) for row in rows}
    if len(rows) != 3 or signature != EXPECTED_EXPORT or any(row[key] != "" for row in rows for key in FIELD_COLUMNS):
        raise ValueError(f"{path.name} does not match the three records and blank visit fields in the demo")
    return rows


def draw_export(canvas, rows):
    draw = ImageDraw.Draw(canvas)
    serif = typeface(65, "georgia.ttf")
    body = typeface(29)
    label = typeface(23, "segoeuib.ttf")
    small = typeface(19)
    mono = typeface(24, "consola.ttf")
    draw.text((110, 145), "The next visit", fill=PINE, font=serif)
    draw.text((114, 233), "Selected columns from the actual ParkCare Audit CSV export", fill=MUTED, font=body)
    draw.line((114, 309, 1806, 309), fill=PINE, width=2)
    draw.text((120, 328), "RECORDED INSPECTION", fill=PINE, font=label)
    draw.text((932, 328), "FIELD OBSERVATIONS TO COMPLETE", fill=PINE, font=label)

    xs = (114, 503, 728, 918, 1098, 1295, 1566, 1806)
    headings = ("Inspection area", "Station / room", "Latest date", "Visit date", "Door status", "Working table count", "Notes")
    draw.rectangle((xs[0], 385, xs[3], 448), fill="#E3EEE9")
    draw.rectangle((xs[3], 385, xs[-1], 448), fill="#EEEBE1")
    for left, heading in zip(xs, headings):
        draw.text((left + 14, 402), heading, fill=PINE, font=label)

    for index, row in enumerate(rows):
        top = 448 + index * 97
        draw.rectangle((xs[0], top, xs[-1], top + 97), fill=SURFACE)
        draw.line((xs[0], top + 97, xs[-1], top + 97), fill=LINE, width=2)
        for x in xs[1:-1]:
            draw.line((x, top, x, top + 96), fill=LINE, width=2)
        draw.text((xs[0] + 14, top + 15), row["Recorded_Area_Name"], fill=PINE, font=typeface(23, "segoeuib.ttf"))
        draw.text((xs[0] + 14, top + 53), row["Recorded_Area_ID"], fill=MUTED, font=small)
        draw.text((xs[1] + 14, top + 31), f"{row['Recorded_Station']} / {row['Recorded_Room']}", fill=PINE, font=mono)
        draw.text((xs[2] + 14, top + 31), row["Recorded_Latest_Date"], fill=PINE, font=mono)
        for x, key in zip(xs[3:], FIELD_COLUMNS):
            draw.text((x + 14, top + 31), row[key], fill=PINE, font=mono)


def draw_capture(canvas, image, box):
    x, y, w, h = box
    view = ImageOps.contain(image.convert("RGB"), (w, h), Image.Resampling.LANCZOS)
    left = x + (w - view.width) // 2
    top = y + (h - view.height) // 2
    draw = ImageDraw.Draw(canvas)
    draw.rectangle((left - 1, top - 1, left + view.width, top + view.height), outline=LINE)
    canvas.paste(view, (left, top))


def picture(scene, source, target, focus=None):
    canvas = Image.new("RGB", SIZE, PAPER)
    draw = ImageDraw.Draw(canvas)
    draw.rectangle((0, 0, 1920, 65), fill=PINE)
    draw.rectangle((0, 981, 1920, 1080), fill=PINE)
    left = scene.section if scene is SCENES[-1] else f"ParkCare Audit   /   {scene.section}"
    draw.text((42, 16), left, fill=SURFACE, font=typeface(26, "segoeuib.ttf"))
    font = typeface(23)
    draw.text((1878, 18), scene.detail, fill=LEGEND, font=font, anchor="ra")

    if source.suffix == ".csv":
        draw_export(canvas, verify_export(source))
    else:
        with Image.open(source) as screenshot:
            if focus:
                crop = tuple(round(value * (screenshot.width / 1266 if index % 2 == 0 else screenshot.height / 713))
                             for index, value in enumerate(focus.crop))
                draw_capture(canvas, screenshot.crop(crop), (866, 139, 984, 782))
                draw.text((107, 202), focus.heading, fill=PINE, font=typeface(58, "georgia.ttf"))
                draw.line((110, 300, 755, 300), fill=LINE, width=2)
                for index, (stat, label) in enumerate(focus.facts):
                    top = 342 + index * 154
                    draw.text((110, top), stat, fill=PINE, font=typeface(58, "georgia.ttf"))
                    draw.text((114, top + 78), label, fill=MUTED, font=typeface(28))
            elif scene is SCENES[-1]:
                draw_capture(canvas, screenshot, (54, 207, 1060, 660))
                draw.text((1177, 294), "ParkCare Audit", fill=PINE, font=typeface(62, "georgia.ttf"))
                draw.multiline_text((1182, 412), "A field checklist for\nwomen’s park restrooms", fill=PINE, font=typeface(37), spacing=17)
                draw.line((1182, 576, 1749, 576), fill=LINE, width=2)
                draw.text((1182, 615), "Yizhou Zhang  ·  InnovateHER", fill=PINE, font=typeface(30, "segoeuib.ttf"))
                draw.text((1182, 672), "Inspection data from NYC Parks", fill=MUTED, font=typeface(25))
            else:
                draw_capture(canvas, screenshot, (37, 81, 1846, 884))
    canvas.save(target)


def make_video(source, target, seconds):
    ffmpeg(
        "-loop", "1", "-framerate", str(FPS), "-i", str(source), "-t", f"{seconds:.6f}",
        "-an", "-c:v", "libx264", "-preset", "ultrafast", "-crf", "17", "-threads", "3",
        "-pix_fmt", "yuv420p", str(target),
    )


def write_concat(path, files):
    path.write_text("".join(f"file '{file.name}'\n" for file in files), encoding="utf-8")


def source_for(scene):
    direct = CAPTURE / f"{scene.capture}.png"
    excerpt = CAPTURE / "08-csv.csv"
    if direct.is_file():
        return direct
    if scene.capture == "08-csv" and excerpt.is_file():
        return excerpt
    return None


async def prepare(temp):
    work = []
    for index, scene in enumerate(SCENES):
        path = temp / f"voice-{index}.mp3"
        work.append((scene, path, await narrate(scene, path)))
    results = []
    for scene, path, cues in work:
        voice_seconds = duration(path)
        seconds = max(scene.seconds, math.ceil((voice_seconds + LEAD + 0.45) * FPS) / FPS)
        results.append((scene, path, cues, seconds))
        print(f"{scene.section:<29} narration {voice_seconds:5.2f}s  /  scene {seconds:5.2f}s", flush=True)
    print(f"Runtime {sum(result[3] for result in results):.2f}s", flush=True)
    return results


def render(temp, work, sources):
    videos = []
    audio = []
    captions = []
    elapsed = 0.0
    for index, ((scene, voice, cues, seconds), source) in enumerate(zip(work, sources)):
        image = temp / f"scene-{index}.png"
        clip = temp / f"scene-{index}.mp4"
        speech = temp / f"voice-{index}.wav"
        picture(scene, source, image)

        if scene.focus:
            cut = round((LEAD + cues[scene.focus.cue][0]) * FPS) / FPS
            after_image = temp / f"scene-{index}-focus.png"
            after_movie = temp / f"scene-{index}-focus.mp4"
            picture(scene, source, after_image, focus=scene.focus)
            make_video(image, clip, cut)
            make_video(after_image, after_movie, seconds - cut)
            videos.extend((clip, after_movie))
        else:
            make_video(image, clip, seconds)
            videos.append(clip)

        ffmpeg("-i", str(voice), "-af", f"adelay={int(LEAD * 1000)}:all=1,apad,atrim=duration={seconds:.6f}",
               "-ar", "48000", "-ac", "1", "-c:a", "pcm_s16le", str(speech))
        audio.append(speech)
        captions.extend((elapsed + LEAD + a, elapsed + LEAD + b, text) for a, b, text in cues)
        elapsed += seconds
        print(f"Composed {source.name}", flush=True)

    if not 120 <= elapsed <= 180:
        raise ValueError(f"Demo must run 120–180 seconds (got {elapsed:.1f})")
    write_concat(temp / "video.ffconcat", videos)
    write_concat(temp / "audio.ffconcat", audio)
    subtitles = temp / f"{STEM}.srt"
    output = temp / f"{STEM}.mp4"
    write_subtitles(subtitles, captions)
    style = (
        "FontName=Segoe UI,FontSize=10.4,PrimaryColour=&H00F8FBFC,OutlineColour=&H00293016,"
        "BorderStyle=1,Outline=0.35,Shadow=0,MarginV=5,MarginL=24,MarginR=24,Alignment=2"
    )
    ffmpeg(
        "-f", "concat", "-safe", "0", "-i", "video.ffconcat",
        "-f", "concat", "-safe", "0", "-i", "audio.ffconcat",
        "-map", "0:v:0", "-map", "1:a:0", "-vf", f"subtitles={subtitles.name}:force_style='{style}'",
        "-af", "loudnorm=I=-16:TP=-1.5:LRA=9", "-c:v", "libx264", "-preset", "fast", "-crf", "19",
        "-threads", "4", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "128k", "-ar", "48000",
        "-movflags", "+faststart", output.name, cwd=temp,
    )
    for result in (output, subtitles):
        copyfile(result, HERE / result.name)
    print(f"{output.name}  /  {duration(output):.2f}s  /  {len(captions)} subtitle cues", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    command = parser.add_mutually_exclusive_group(required=True)
    command.add_argument("--check", action="store_true")
    command.add_argument("--check-audio", action="store_true")
    command.add_argument("--render", action="store_true")
    args = parser.parse_args()

    sources = [source_for(scene) for scene in SCENES]
    if args.check:
        for scene, source in zip(SCENES, sources):
            print(source.name if source else f"Missing {scene.capture}.png")
        return
    if args.render and None in sources:
        missing = ", ".join(scene.capture for scene, source in zip(SCENES, sources) if source is None)
        raise SystemExit(f"Missing captures in {CAPTURE}: {missing}")

    with tempfile.TemporaryDirectory(prefix="parkcare-demo-") as folder:
        temp = Path(folder)
        work = asyncio.run(prepare(temp))
        if args.render:
            render(temp, work, sources)


if __name__ == "__main__":
    main()
