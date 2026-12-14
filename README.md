# Instagram Media Downloader

A Chrome and Firefox extension that saves photos and videos from Instagram, from a small button on each: a post's photo or video, a **whole carousel**, **stories**, **highlights** and **profile pictures** in their largest size. Videos also save as just their sound, as an **MP3**.

## Install

**Chrome, from this folder:** open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and choose this folder. Reload any open Instagram tabs.

**Firefox (for trying out changes):** run `site\make-zip.ps1`, open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on** and choose `store\instagram-media-downloader-firefox.zip`. It stays until Firefox is closed.

After changing the files, click the reload icon on its card in `chrome://extensions`, then reload the Instagram tab.

## Use

Point at a photo or video: a save icon appears in its top-left corner (or the corner chosen in the toolbar panel). It sits over the photo rather than among Instagram's buttons, so Instagram's own layout never changes. Click it:

- **A photo** saves in full size, as Instagram has it, with its file size shown.
- **A video** saves as an MP4 in each size Instagram has (**Original**, and smaller ones when there are), as an **MP3** (192 kbps, just the sound) or as its **Cover** (the still shown before it plays).
- **A carousel** shows all its photos and videos as thumbnails, with the one on screen picked. Pick another, or **All in this post** to save them all into one folder.
- **A story** (open, at `/stories/…`) offers the one on screen, any other of that person's current stories, or **all of their stories** into one folder.
- **A highlight**: on a profile, the button on a highlight's circle saves the **whole highlight** into one folder (or any one of it). An open highlight works like a story.
- **A profile picture**: on a profile's page, the button on the picture saves it in its largest size (usually 1080×1080, where Instagram shows 150).
- Posts in a profile's grid and on the explore page have a button too, so they save without opening.

A ring around the icon shows the progress; click it to cancel. Files go to the Downloads folder as `username_shortcode.jpg`, `username_shortcode_2.mp4` (the 2nd of a carousel), `username_story_<id>.jpg`, `username_<highlight title>_3.jpg` and `username_profile_picture.jpg`. "All" saves into a folder named after the post, the stories or the highlight.

The toolbar panel sets the button's corner and whether it waits for the pointer (**On hover**, the default) or shows all the time (**Always**), kept in the browser's sync storage (`settings.js`). Stories keep the button below their header, and profile pictures and highlights have it as a small badge in their corner. The panel also says whether it's running on the tab and what it found there. **Support the creator** opens the donate page on nikma.xyz, **Visit creator website** opens nikma.xyz and **Contact the creator on X** opens @xnikma on X (all three are in `LINKS` in `popup.js`). Under **Something not working?**, **Copy details** copies how the page is built, as element names and counts only, for reporting a problem.

Only save what you own or have permission to use.

## How it works

| File | What it does |
| --- | --- |
| `page.js` | Runs in Instagram's own page and reads the photo and video addresses out of the JSON that Instagram loads anyway, and out of the JSON in the page itself. |
| `content.js`, `content.css` | The buttons and the menu. |
| `background.js` | Checks each request and downloads the files, straight from Instagram's own servers (`*.cdninstagram.com`, `*.fbcdn.net`). |
| `convert.js`, `encode-worker.js` | Make MP3s on this computer: in Chrome in an offscreen document (`offscreen.html`), in Firefox in the background page. |
| `popup.html`, `popup.js` | The toolbar panel. |
| `vendor/` | [@breezystack/lamejs](https://github.com/shijinyu/lamejs) 1.2.7, a JavaScript port of [LAME](https://lame.sourceforge.io) (LGPL-3.0), unmodified. |

What a button saves is matched to Instagram's JSON by file name (Instagram serves every size of a photo under the same name), by the post's address in the links around it, and by the page's address. That works the same in every language Instagram is shown in. Which of a carousel's photos is showing comes from its file name or from how far its slide is moved along; which story is showing from its file name, the story's id in the address, or the progress bars along its top.

When the page hasn't loaded something (a post that was already on the page, a highlight that isn't open, a profile picture in full size), `page.js` asks Instagram for it the way Instagram's own page does: from instagram.com, signed in as the user, with Instagram's web app id. Only when the user clicks or points at a download button, and only Instagram itself. Nothing is sent anywhere else.

Limits: MP3s of videos up to 20 minutes, because the whole sound is held in memory. Live videos can't be saved. Private accounts only work if you follow them, like on Instagram itself.

## Download page

`site/` holds what nikma.xyz shows for the extension, and its downloads. After changing the extension, rebuild the zips:

```powershell
powershell -ExecutionPolicy Bypass -File site\make-zip.ps1
```

It writes the website's zip, `site\instagram-media-downloader.zip` (the files in a folder, for **Load unpacked** after unzipping), and `store\`'s zips for the Chrome Web Store and Firefox Add-ons. The Firefox add-on's ID is `instagram-media-downloader@nikma.xyz`; Mozilla never lets it change, so it stays even if the extension is renamed.

The zips and a signed `.xpi` are built files, so they aren't in git.

## If it breaks

Instagram changes its page from time to time. If buttons go missing, look at `scan()`, `postish()` and `frameOf()` in `content.js`. If a menu can't find what to save, look at `collect()` in `page.js` (what it reads from Instagram's JSON) and `describe()` in `content.js`. The toolbar panel's **Copy details** shows how many photos and videos on the page were matched to Instagram's JSON (`bigMediaKnown` of `bigMedia`).

## License

MIT (see `LICENSE`), except for the library in `vendor/`, which has its own license.

Not affiliated with Instagram or Meta.
