# Sandook

One app for files and photos on your own Windows PC. It joins [Nextcloud](https://nextcloud.com), which looks after
files, folders and sharing, with [Immich](https://immich.app), which looks after photos and videos.

**This is an early test, not an app you can use yet.** It checks that the two can work as one: every photo is stored
once, keeps its albums when it moves, and is seen only by the people Nextcloud allows.

- `bridge` keeps Immich in step with Nextcloud.
- `app/sandook` is the part inside Nextcloud: the timeline page, the single sign-in and the notifications.
- `proof` is the test. It runs on GitHub with made-up people and pictures.

Not made or supported by Nextcloud or Immich. Licensed under the AGPL v3 or later, like both of them.