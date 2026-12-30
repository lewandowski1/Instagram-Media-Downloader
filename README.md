# Instagram Media Downloader

A Chrome and Firefox extension that saves photos and videos from Instagram, from a small button on each: a post's photo or video, a **whole carousel**, **stories**, **highlights** and **profile pictures** in their largest size. Videos also save as just their sound, as an **MP3**, or as a **GIF**.

## Install

**From the website:** [nikma.xyz](https://nikma.xyz/extensions/instagram-media-downloader/) has the zip for Chrome and the add-on for Firefox (signed by Mozilla, but not listed on Firefox Add-ons), with the steps.

**Chrome, from this folder:** open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and choose this folder. Reload any open Instagram tabs.

**Firefox (for trying out changes):** run `site\make-zip.ps1`, open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on** and choose `store\instagram-media-downloader-firefox.zip`. It stays until Firefox is closed.

After changing the files, click the reload icon on its card in `chrome://extensions`, then reload the Instagram tab.

## Use

Point at a photo or video: a save icon appears in its top-left corner (or the corner chosen in the toolbar panel). It sits over the photo rather than among Instagram's buttons, so Instagram's own layout never changes. Click it:

- **A photo** saves in full size, as Instagram has it, with its file size shown.
- **A video** saves as an MP4 in each size Instagram has (**Original**, and smaller ones when there are). When Instagram has a sharper version than its ordinary MP4, that comes first: **Full HD** (1080p), next to **Standard** (usually 720p). Full HD is in a newer format (VP9), which some phones and video editors don't play. A video also saves as an **MP3** (192 kbps, just the sound), as a **GIF** (up to 480 pixels wide and 30 seconds long) or as its **Cover** (the still shown before it plays).
- **A carousel** shows all its photos and videos as thumbnails, with the one on screen picked (a story or highlight that plays on is followed, until you pick). Click another, or tick several (Shift and a click takes everything between) and save them together, or take **All in this post**. Several go into one folder. The menu stays open when you click Instagram's own Next and Back, and shows whichever photo is on screen.
- **A story** (open, at `/stories/…`) offers the one on screen, any other of that person's current stories, or **all of their stories** into one folder. It stands still while the menu is open, and plays on when it closes.
- **A highlight**: on a profile, the button on a highlight's circle saves the **whole highlight** into one folder (or any one of it). An open highlight works like a story. The first time on a page, Instagram may not hand a highlight over from its circle: the menu then opens it for you, with its own menu, and after that the other circles work directly.
- **A profile picture**: on a profile's page, the button on the picture saves it in its largest size (usually 1080×1080, where Instagram shows 150).
- Posts in a profile's grid and on the explore page have a button too, so they save without opening.

A ring around the icon shows the progress; click it to cancel. Files go to the Downloads folder as `username_shortcode.jpg`, `username_shortcode_2.mp4` (the 2nd of a carousel), `username_story_<id>.jpg`, `username_<highlight title>_3.jpg` and `username_profile_picture.jpg`. "All" saves into a folder named after the post, the stories or the highlight.

**Where files go** is set under **Save to** in the toolbar panel. In Chrome, **Change** opens a folder picker, and any folder will do except Desktop, Documents and Downloads themselves (Chrome doesn't give those out; a folder inside them is fine). Chrome asks twice the first time: **Allow**, and then **Allow on every visit**, so it still knows the folder tomorrow. The arrow goes back to Downloads. If the folder is moved, or Chrome wants the OK again, files go to Downloads and a note says so, so nothing is lost. Firefox has no such picker, so there **Change** names a folder inside Downloads. With **Ask where to save each file** on, the browser's Save As asks each time, and several at once become one ZIP.

The toolbar panel also sets the button's corner and whether it waits for the pointer (**On hover**, the default) or shows all the time (**Always**), kept in the browser's sync storage (`settings.js`). Stories keep the button below their header, and profile pictures and highlights have it as a small badge in their corner. The panel also says whether it's running on the tab and what it found there. **Support the creator** opens the donate page on nikma.xyz, **Visit creator website** opens nikma.xyz and **Contact the creator on X** opens @xnikma on X (all three are in `LINKS` in `popup.js`). Under **Something not working?**, **Copy details** copies how the page is built, as element names and counts only, for reporting a problem.

Only save what you own or have permission to use.

## How it works

| File | What it does |
| --- | --- |
| `page.js` | Runs in Instagram's own page and reads the photo and video addresses out of the JSON that Instagram loads anyway, and out of the JSON in the page itself. |
| `content.js`, `content.css` | The buttons and the menu. |
| `background.js` | Checks each request and downloads the files, straight from Instagram's own servers (`*.cdninstagram.com`, `*.fbcdn.net`). |
| `picked.js`, `folder.html`, `folder.js` | The folder picked under **Save to** (Chrome only): asking for it, keeping it and writing in it. |
| `convert.js`, `encode-worker.js` | Make MP3s, GIFs and ZIPs on this computer: in Chrome in an offscreen document (`offscreen.html`), in Firefox in the background page. |
| `join.js` | Puts the picture and the sound of a Full HD video, which Instagram keeps as two files, into one MP4. Nothing is encoded again. |
| `popup.html`, `popup.js` | The toolbar panel. |
| `vendor/` | [gifenc](https://github.com/mattdesl/gifenc) 1.0.3 (MIT) and [@breezystack/lamejs](https://github.com/shijinyu/lamejs) 1.2.7, a JavaScript port of [LAME](https://lame.sourceforge.io) (LGPL-3.0), both unmodified apart from gifenc's source map line. |

What a button saves is matched to Instagram's JSON by file name (Instagram serves every size of a photo under the same name), by the post's address in the links around it, and by the page's address. That works the same in every language Instagram is shown in. Which of a carousel's photos is showing comes from its file name or from how far its slide is moved along; which story is showing from its file name, the story's id in the address, or the progress bars along its top.

How large a video really is comes from the start of the file itself (`sizeOf()` in `background.js`), because Instagram's pages say how large the upload was, or nothing. The sharper versions come from the list that Instagram's own player uses (`video_dash_manifest`, read by `sharpOf()` in `page.js`).

When the page hasn't loaded something (a post that was already on the page, a highlight that isn't open, a profile picture in full size), `page.js` asks Instagram for it the way Instagram's own page does: from instagram.com, signed in as the user, with Instagram's web app id. Only when the user clicks or points at a download button, and only Instagram itself. Nothing is sent anywhere else.

Limits: MP3s of videos up to 20 minutes, because the whole sound is held in memory, and GIFs of the first 30 seconds. Live videos can't be saved. **All** and ticking several take the ordinary MP4s, which play everywhere. Signed out, Instagram only hands over a post on the post's own page, so in a profile's grid the menu offers to open it. Private accounts only work if you follow them, like on Instagram itself.

## Download page

`site/` holds what [nikma.xyz](https://nikma.xyz/extensions/instagram-media-downloader/) shows for the extension: the demo video (`demo.mp4`, with `poster.webp` as its first frame), a smaller copy for the extensions overview (`card.mp4`), the logo (`icon.png`), a still picture (`screenshot.webp`, not used by the pages) and the downloads. The people and posts in the video are made up; its photos are free ones (CC0). After changing the extension, rebuild the zips:

```powershell
powershell -ExecutionPolicy Bypass -File site\make-zip.ps1
```

It writes the website's zip, `site\instagram-media-downloader.zip` (the files in a folder, for **Load unpacked** after unzipping), and `store\`'s zips for the Chrome Web Store and Firefox Add-ons. The Firefox add-on's ID is `instagram-media-downloader@nikma.xyz`; Mozilla never lets it change, so it stays even if the extension is renamed.

The Firefox download, `site/instagram-media-downloader.xpi`, is the Firefox zip signed by Mozilla. For a new version, raise `version` in `manifest.json` (Mozilla signs each version once), rebuild the zips, then in `../extensions-site` run `npm run firefox -- instagram-media-downloader`, which has it signed and saves the `.xpi` here, and `npm run sync`. Firefox doesn't update it by itself: people get a new version from the website.

The zips and the `.xpi` are built files, so they aren't in git.

## If it breaks

Instagram changes its page from time to time. If buttons go missing, look at `scan()`, `postish()` and `frameOf()` in `content.js`. If a menu can't find what to save, look at `collect()` in `page.js` (what it reads from Instagram's JSON) and `describe()` in `content.js`. The toolbar panel's **Copy details** shows how many photos and videos on the page were matched to Instagram's JSON (`bigMediaKnown` of `bigMedia`).

## License

MIT (see `LICENSE`), except for the libraries in `vendor/`, which have their own licenses.

Not affiliated with Instagram or Meta.
