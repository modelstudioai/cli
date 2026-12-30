# Video post-processing (ffmpeg)

> Hand-maintained guide for video post-processing.
> Entry point: [SKILL.md → Video post-processing](../../SKILL.md#video-post-processing).

Check the selected model and [video command](../commands/video.md) before splitting a request. For HappyWan generation and reference video, omit `--duration` for smart duration or specify 2–45 seconds. Video editing has its own limits. Use **ffmpeg** when the task requires multiple clips or a separate soundtrack.

## Concatenate clips

```bash
printf "file 'clip1.mp4'\nfile 'clip2.mp4'\n" > list.txt
ffmpeg -f concat -safe 0 -i list.txt -c copy output.mp4
```

## Add a narration / background audio track

```bash
# Choose a voice ID for the active model and set VOICE and TEXT.
bl speech synthesize --list-voices
bl speech synthesize --text "$TEXT" --voice "$VOICE" --format mp3 --out narration.mp3

# Replace the soundtrack. Pad short narration with silence to preserve the full video.
ffmpeg -i output.mp4 -i narration.mp3 -map 0:v:0 -map 1:a:0 -c:v copy -c:a aac -af apad -shortest final.mp4
```

[Speech synthesis](../commands/speech.md#bl-speech-synthesize) requires a voice for the selected model. Set `--format` to match the output filename. The mux above trims narration longer than the video. To keep existing audio as well, mix the tracks before muxing.

## Typical pipeline

1. `bl video generate` / `bl video ref` → one or more clips.
2. `bl speech synthesize` → narration audio (optional).
3. `ffmpeg -f concat` → stitch clips.
4. Mux the selected soundtrack and verify the final duration.
