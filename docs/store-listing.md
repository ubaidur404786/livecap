# Chrome Web Store submission

Everything to paste into the [Developer Dashboard](https://chrome.google.com/webstore/devconsole).
Upload: `dist/LiveCap-<version>-store.zip` (built by `python tools/package.py`).

## Store listing

**Name:** LiveCap: French captions + English translation

**Summary** (132 characters max):
French captions with English translation on Facebook, Instagram and TikTok videos. Runs on your PC, offline, no account.

**Description:**
LiveCap puts French captions with the English translation right on top of Facebook, Instagram and TikTok videos, so you can understand French videos that have no subtitles.

• Click the CC button on a video: the first caption is ready in about a second
• French on top, English below, each word lights up as it is spoken
• Captions are made ahead of playback, so they stay perfectly in sync
• Save captions as an .srt subtitle file
• Shortcut: Alt+Shift+L

Private by design: speech recognition runs entirely on your computer's CPU inside the extension, and translation uses Chrome's built-in on-device translator. No audio or text ever leaves your PC. No account, no server, no graphics card needed.

Speech model: NVIDIA FastConformer French (CC-BY-4.0), optimized to run 11× faster than real time on a normal laptop CPU.

**Category:** Accessibility · **Language:** English

**Graphics:**
- Icon: `extension/icons/icon128.png`
- Screenshot (1280×800): crop or pad `docs/screenshots/demo.png`
- Small promo tile (440×280): optional

## Privacy tab

**Single purpose:** Show captions and English translations for the speech in videos the user is watching.

**Permission justifications:**
| Permission | Why |
|---|---|
| `host_permissions: <all_urls>` | Read the media file of the video the user captions, which is served from the site's video servers (e.g. fbcdn.net, cdninstagram.com, tiktokcdn.com) |
| `declarativeNetRequestWithHostAccess` | Send the site's own Referer/Origin with that media request, which TikTok's video servers require |
| `tabCapture` | Fallback: caption from the tab's audio when the media file can't be read |
| `offscreen` | Run the on-device speech engine and audio capture in a hidden extension page |
| `scripting`, `activeTab` | Add the caption overlay to the tab the user starts LiveCap on |
| `storage` | Remember the user's caption settings |
| `downloads` | Save captions as an .srt file when the user clicks Download |

**Remote code:** No, all code ships in the package.

**Data usage:** tick nothing (no data collected). Certify the three disclosures.

**Privacy policy URL:** `https://github.com/ubaidur404786/livecap/blob/main/docs/privacy.md`
