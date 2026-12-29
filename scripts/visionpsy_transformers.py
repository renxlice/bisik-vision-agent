"""Official Hugging Face Transformers reference runner for qvac/VisionPsy2-850M.

Provides a 100% stock PyTorch/Transformers alternative to llama-server so any
judge or researcher can repeat our exact 3 test cases using the official
Hugging Face usage example (image BEFORE question, enable_thinking=False).

Usage:
  python scripts/visionpsy_transformers.py examples/case1-clean-slide-table.png
  python scripts/visionpsy_transformers.py --image examples/case1-clean-slide-table.png --prompt "..."
"""

import argparse
import json
import sys
import time
from pathlib import Path

DEFAULT_PROMPT = (
    "Inspect this live meeting screenshot and return ONE compact JSON object.\n"
    'First classify "screen_type": use "webcam_grid_only" if the screen ONLY shows video-call participant avatars '
    'or webcam tiles with NO shared slide, chart, table, document, or code; otherwise use "slide_or_document".\n'
    'If "screen_type" is "webcam_grid_only", return: {"screen_type": "webcam_grid_only", "has_visual_data": false, '
    '"title": "", "is_blurry_or_cropped": false, "confidence": "high", "warnings": [], '
    '"summary": "No shared slide or document visible.", "metrics": []}\n'
    'If "screen_type" is "slide_or_document", return: {"screen_type": "slide_or_document", "has_visual_data": true, '
    '"title": "short slide title", "is_blurry_or_cropped": false, "confidence": "high|medium|low", "warnings": [], '
    '"summary": "1-2 sentence factual summary", '
    '"metrics": [{"label": "Exact Metric Name", "value": "exact visible value with unit", "note": "optional visible note"}]}\n'
    "Rules: Copy numbers and units verbatim from the image. Never use generic placeholders like 'Metric Name'. "
    "If text looks blurry or cropped at the border, set is_blurry_or_cropped to true, lower confidence, and add a warning."
)


def main():
    parser = argparse.ArgumentParser(description="Run qvac/VisionPsy2-850M via Hugging Face Transformers.")
    parser.add_argument("image_pos", nargs="?", help="Positional path to local PNG/JPG image.")
    parser.add_argument("--image", dest="image_flag", help="Path to local PNG/JPG image.")
    parser.add_argument("--prompt", default=DEFAULT_PROMPT, help="Question/instruction text (optional).")
    parser.add_argument("--model", default="qvac/VisionPsy2-850M", help="HF model ID.")
    parser.add_argument("--max-new-tokens", type=int, default=420)
    args = parser.parse_args()

    chosen_image = args.image_flag or args.image_pos
    if not chosen_image:
        parser.error("Provide an image path positionally or via --image.")

    img_path = Path(chosen_image).resolve()
    if not img_path.is_file():
        print(json.dumps({"error": f"Image not found: {img_path}"}))
        sys.exit(1)

    import torch
    from transformers import AutoModelForImageTextToText, AutoProcessor

    t0 = time.perf_counter()
    processor = AutoProcessor.from_pretrained(args.model)
    dtype = torch.bfloat16 if torch.cuda.is_available() else torch.float32
    model = AutoModelForImageTextToText.from_pretrained(
        args.model,
        dtype=dtype,
        device_map="auto" if torch.cuda.is_available() else None,
    )
    load_ms = round((time.perf_counter() - t0) * 1000)

    messages = [
        {
            "role": "user",
            # Official rule: image MUST come before text
            "content": [
                {"type": "image", "url": str(img_path)},
                {"type": "text", "text": args.prompt},
            ],
        }
    ]

    t1 = time.perf_counter()
    inputs = processor.apply_chat_template(
        messages,
        add_generation_prompt=True,
        tokenize=True,
        return_dict=True,
        return_tensors="pt",
        enable_thinking=False,
    )
    if torch.cuda.is_available():
        inputs = inputs.to(model.device)

    with torch.no_grad():
        out = model.generate(**inputs, max_new_tokens=args.max_new_tokens, do_sample=False)

    decoded = processor.decode(out[0, inputs["input_ids"].shape[1] :], skip_special_tokens=True)
    infer_ms = round((time.perf_counter() - t1) * 1000)

    print(
        json.dumps(
            {
                "model": args.model,
                "device": "cuda" if torch.cuda.is_available() else "cpu",
                "load_ms": load_ms,
                "elapsed_ms": infer_ms,
                "raw_text": decoded,
            },
            ensure_ascii=False,
        )
    )


if __name__ == "__main__":
    main()
