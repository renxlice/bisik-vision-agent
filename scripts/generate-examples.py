"""Generate 3 clean, fictional, 100% permission-clear test screenshots for VisionPsy2 evaluation.

Case 1: Clean meeting share-screen showing a presentation table where one metric
        (Validation Accuracy: 94.2%) contradicts the verified reference report (91.8%).
Case 2: Video-call participant grid with NO shared slide (tests Smart Vision Gate -> NO_VISUAL_DATA).
Case 3: Tricky low-bandwidth blurry & partially cropped financial/model chart slide
        (tests VisionPsy2 limits on small compressed decimals + crop-zoom retry & uncertainty flagging).
"""

from pathlib import Path
from PIL import Image, ImageDraw, ImageFont, ImageFilter

OUT_DIR = Path(__file__).resolve().parent.parent / "examples"
OUT_DIR.mkdir(parents=True, exist_ok=True)


def load_font(size: int, bold: bool = False):
    candidates = (
        [
            "C:/Windows/Fonts/segoeuib.ttf",
            "C:/Windows/Fonts/arialbd.ttf",
            "C:/Windows/Fonts/calibrib.ttf",
        ]
        if bold
        else [
            "C:/Windows/Fonts/segoeui.ttf",
            "C:/Windows/Fonts/arial.ttf",
            "C:/Windows/Fonts/calibri.ttf",
        ]
    )
    for path in candidates:
        if Path(path).exists():
            return ImageFont.truetype(path, size)
    return ImageFont.load_default()


def draw_meeting_chrome(draw: ImageDraw.ImageDraw, width: int, height: int, subtitle: str):
    # Subtle video-call top bar
    draw.rectangle([0, 0, width, 44], fill=(22, 24, 28))
    draw.ellipse([18, 16, 30, 28], fill=(220, 76, 62))
    draw.text((40, 12), f"Live Meeting Window  |  {subtitle}", fill=(225, 228, 232), font=load_font(16, True))
    draw.text((width - 210, 13), "00:18:42   HD Local", fill=(154, 162, 174), font=load_font(14))
    # Bottom meeting controls bar
    draw.rectangle([0, height - 52, width, height], fill=(22, 24, 28))
    labels = ["Mic", "Cam", "Share", "Chat", "Leave"]
    start_x = width // 2 - 200
    for idx, label in enumerate(labels):
        bx = start_x + idx * 84
        bg = (195, 58, 48) if label == "Leave" else (46, 51, 60)
        draw.rounded_rectangle([bx, height - 42, bx + 70, height - 12], radius=8, fill=bg)
        draw.text((bx + 16, height - 35), label, fill=(242, 244, 248), font=load_font(13, True))


def make_case1_clean_slide():
    w, h = 1280, 720
    img = Image.new("RGB", (w, h), (16, 18, 22))
    draw = ImageDraw.Draw(img)
    draw_meeting_chrome(draw, w, h, "Dr. Rina (Presenting) — Aurora_Final_Defense.pptx")

    # Main shared slide canvas (clean high-contrast white slide)
    sx, sy, sw, sh = 42, 62, 970, 588
    draw.rounded_rectangle([sx, sy, sx + sw, sy + sh], radius=10, fill=(250, 249, 246), outline=(210, 206, 198), width=2)

    # Slide header
    draw.text((sx + 44, sy + 32), "SLIDE 14  |  MODEL BENCHMARK SUMMARY", fill=(138, 90, 50), font=load_font(16, True))
    draw.text((sx + 44, sy + 58), "Aurora Edge Classifier — Chapter 4 Evaluation", fill=(20, 22, 26), font=load_font(32, True))
    draw.line([(sx + 44, sy + 108), (sx + sw - 44, sy + 108)], fill=(215, 210, 200), width=2)

    # Table box
    tx, ty = sx + 44, sy + 138
    col_w = [340, 240, 300]
    row_h = 66
    headers = ["Evaluation Metric", "Slide 14 Value", "Target Benchmark"]
    rows = [
        ("Validation Accuracy", "94.2%", ">= 90.0% (Pass)"),
        ("F1 Score", "90.4%", ">= 88.0% (Pass)"),
        ("Median Latency (p50)", "142 ms", "< 200 ms (Pass)"),
        ("False Positive Rate", "2.1%", "< 3.0% (Pass)"),
    ]

    # Header row
    draw.rectangle([tx, ty, tx + sum(col_w), ty + row_h], fill=(32, 36, 44))
    cx = tx
    for i, header in enumerate(headers):
        draw.text((cx + 18, ty + 20), header, fill=(248, 248, 248), font=load_font(20, True))
        cx += col_w[i]

    # Data rows
    for r_idx, row in enumerate(rows):
        ry = ty + (r_idx + 1) * row_h
        bg = (255, 255, 255) if r_idx % 2 == 0 else (243, 241, 236)
        draw.rectangle([tx, ry, tx + sum(col_w), ry + row_h], fill=bg, outline=(222, 218, 210))
        cx = tx
        for c_idx, cell in enumerate(row):
            color = (176, 48, 36) if (r_idx == 0 and c_idx == 1) else (24, 26, 30)
            f = load_font(22, True) if c_idx == 1 else load_font(20, False)
            draw.text((cx + 18, ry + 19), cell, fill=color, font=f)
            cx += col_w[c_idx]

    # Slide footer note
    draw.text(
        (sx + 44, sy + sh - 54),
        "Source: Aurora Pilot Evaluation (n = 1,200 held-out samples, CPU-only inference)",
        fill=(96, 100, 108),
        font=load_font(16),
    )

    # Right sidebar participant tiles (small)
    px = sx + sw + 22
    for idx, (name, accent) in enumerate([("Dr. Rina (Host)", (72, 118, 168)), ("Andi (You)", (140, 96, 58)), ("Budi (Panel)", (76, 128, 102))]):
        py = 62 + idx * 198
        draw.rounded_rectangle([px, py, w - 24, py + 180], radius=10, fill=(32, 36, 44), outline=(54, 60, 72))
        cx_av, cy_av = (px + w - 24) // 2, py + 76
        draw.ellipse([cx_av - 34, cy_av - 34, cx_av + 34, cy_av + 34], fill=accent)
        draw.text((cx_av - 10, cy_av - 14), name[0], fill=(255, 255, 255), font=load_font(26, True))
        draw.text((px + 14, py + 144), name, fill=(224, 228, 234), font=load_font(15))

    out = OUT_DIR / "case1-clean-slide-table.png"
    img.save(out, "PNG")
    print("Saved:", out)


def make_case2_webcam_no_slide():
    w, h = 1280, 720
    img = Image.new("RGB", (w, h), (18, 20, 24))
    draw = ImageDraw.Draw(img)
    draw_meeting_chrome(draw, w, h, "Weekly Sync — Camera Grid Only (No Screen Shared)")

    tiles = [
        ("Dr. Rina (Panel Chair)", (64, 104, 148), (44, 66, 622, 344)),
        ("Prof. Hendra (Examiner)", (104, 86, 138), (656, 66, 1236, 344)),
        ("Andi (Presenter)", (142, 92, 54), (44, 368, 622, 646)),
        ("Siti (Co-Author)", (68, 124, 96), (656, 368, 1236, 646)),
    ]

    for name, color, (x1, y1, x2, y2) in tiles:
        draw.rounded_rectangle([x1, y1, x2, y2], radius=14, fill=(32, 36, 44), outline=(56, 62, 74), width=2)
        cx, cy = (x1 + x2) // 2, (y1 + y2) // 2 - 14
        # Stylized silhouette avatar (webcam placeholder)
        draw.ellipse([cx - 56, cy - 56, cx + 56, cy + 56], fill=color)
        draw.text((cx - 16, cy - 22), name[0], fill=(255, 255, 255), font=load_font(42, True))
        draw.rounded_rectangle([x1 + 16, y2 - 42, x1 + 250, y2 - 14], radius=6, fill=(20, 22, 26))
        draw.text((x1 + 26, y2 - 37), name, fill=(235, 238, 242), font=load_font(15, True))

    out = OUT_DIR / "case2-webcam-no-slide.png"
    img.save(out, "PNG")
    print("Saved:", out)


def make_case3_blurry_cropped_tricky():
    # Start from a crisp Q3 financial/ops slide, then crop awkwardly & apply realistic low-bandwidth compression + mild blur
    w, h = 1120, 640
    img = Image.new("RGB", (w, h), (246, 244, 239))
    draw = ImageDraw.Draw(img)

    # Top bar partially cut off at top edge
    draw.text((34, 14), "Q3 OPERATING REVIEW  |  PILOT FINANCIAL SUMMARY (DRAFT)", fill=(130, 82, 46), font=load_font(15, True))
    draw.text((34, 38), "Aurora Edge — Q3 Margin & Infrastructure Ledger", fill=(22, 24, 28), font=load_font(28, True))

    # Left side: Bar chart with dense small labels
    draw.rectangle([34, 96, 560, 560], fill=(255, 255, 255), outline=(212, 208, 200), width=2)
    draw.text((54, 114), "Quarterly Gross Margin (%)", fill=(35, 38, 44), font=load_font(19, True))
    bars = [("Q1", 36.4, (130, 148, 168)), ("Q2", 38.9, (112, 138, 166)), ("Q3 (Slide)", 44.8, (186, 62, 48))]
    base_y = 500
    for idx, (label, val, col) in enumerate(bars):
        bx = 96 + idx * 145
        bh = int(val * 6.8)
        draw.rectangle([bx, base_y - bh, bx + 84, base_y], fill=col)
        draw.text((bx + 12, base_y - bh - 26), f"{val:.1f}%", fill=col, font=load_font(18, True))
        draw.text((bx + 8, base_y + 12), label, fill=(55, 60, 68), font=load_font(16, True))

    # Right side: Dense compact metrics table (right edge intentionally cropped slightly to simulate bad screen-share zoom!)
    draw.rectangle([590, 96, 1110, 560], fill=(255, 255, 255), outline=(212, 208, 200), width=2)
    draw.text((612, 114), "Operating KPIs (Q3 Snapshot)", fill=(35, 38, 44), font=load_font(19, True))
    items = [
        ("Q3 Gross Margin", "44.8%", "vs 41.2% ledger"),
        ("Monthly Infra Cost", "$1,240", "stable QoQ"),
        ("Active Pilot Teams", "38", "+12 net new"),
        ("Target SLA Uptime", "99.5%", "met all mos."),
        ("p50 Inference Time", "142 ms", "laptop CPU"),
    ]
    for idx, (k, v, note) in enumerate(items):
        ry = 162 + idx * 72
        draw.line([(612, ry - 8), (1096, ry - 8)], fill=(230, 226, 218), width=1)
        draw.text((612, ry + 6), k, fill=(45, 48, 54), font=load_font(16, True))
        draw.text((845, ry + 4), v, fill=(176, 48, 36) if idx == 0 else (24, 26, 30), font=load_font(20, True))
        draw.text((955, ry + 8), note, fill=(115, 120, 128), font=load_font(14))

    # Simulate low-bandwidth Zoom screen-share: downscale -> upscale + mild blur + partial crop + JPEG compression artifact
    cropped = img.crop((18, 6, 1045, 582))  # cuts off rightmost edge of notes column!
    lowres = cropped.resize((520, 292), Image.Resampling.BILINEAR).resize((1040, 584), Image.Resampling.BILINEAR)
    blurry = lowres.filter(ImageFilter.GaussianBlur(radius=1.15))

    # Round-trip through low-quality JPEG in memory to introduce authentic video-call compression blocks
    import io
    buf = io.BytesIO()
    blurry.save(buf, format="JPEG", quality=32)
    buf.seek(0)
    tricky = Image.open(buf).convert("RGB")

    out = OUT_DIR / "case3-blurry-cropped-tricky.png"
    tricky.save(out, "PNG")
    print("Saved:", out)


if __name__ == "__main__":
    make_case1_clean_slide()
    make_case2_webcam_no_slide()
    make_case3_blurry_cropped_tricky()
