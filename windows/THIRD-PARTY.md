# Programs included with Sandook

Sandook is licensed under the GNU Affero General Public License v3 or later. Its source code is at
https://github.com/12thpassengineer/sandook. It runs the official Nextcloud 35.0.4 release (source: https://github.com/nextcloud/server), without its sample files, manual, web updater, one picture and source maps, and a changed copy of Immich
4.0.1. It is not made or supported by Nextcloud GmbH or the Immich project, whose names are their own trademarks.

| Program | Used for | License |
| --- | --- | --- |
| [Nextcloud](https://nextcloud.com) with its apps Talk and Notes | Files, sharing, accounts, chat and notes | AGPL v3 or later |
| [Immich](https://immich.app), [changed](https://github.com/12thpassengineer/immich) as in `immich/sandook.patch` | Timeline, thumbnails and videos | AGPL v3 |
| [PHP](https://www.php.net), with the redis and imagick extensions | Running Nextcloud | PHP License |
| [ImageMagick](https://imagemagick.org) | Previews of pictures in Files | ImageMagick License |
| [Node.js](https://nodejs.org) | Running Immich, and starting and stopping the parts | MIT |
| [Caddy](https://caddyserver.com) | The web server | Apache 2.0 |
| [PostgreSQL](https://www.postgresql.org) and [pgvector](https://github.com/pgvector/pgvector) | The database | PostgreSQL License |
| [Valkey](https://valkey.io) | Cache, file locks and the job queue | BSD 3-Clause |
| [Cygwin/MSYS2 runtime](https://www.msys2.org) | Running Valkey on Windows | LGPL v3 with a linking exception |
| [gzip](https://www.gnu.org/software/gzip) | Comes with Immich's programs | GPL v3 |
| [FFmpeg, Jellyfin build](https://github.com/jellyfin/jellyfin-ffmpeg) | Converting videos | GPL v3 |
| [libvips](https://www.libvips.org) and its libraries | Reading photos | LGPL v2.1 and others |
| [libheif](https://github.com/strukturag/libheif), [libde265](https://github.com/strukturag/libde265) | Reading iPhone photos | LGPL v3 |
| [x265](https://bitbucket.org/multicoreware/x265_git) | Included with libheif | GPL v2 |
| [ExifTool](https://exiftool.org) | Reading photo details | Artistic License or GPL |
| [Python](https://www.python.org), [ONNX Runtime](https://onnxruntime.ai) and others, listed in `Faces and word search.md` | Faces and word search | PSF License, MIT and others |
| [MapLibre GL JS](https://maplibre.org) | The street map | BSD 3-Clause |
| [Natural Earth](https://www.naturalearthdata.com) | The simple map without internet | Public domain |
| [cppcryptfs](https://github.com/bailey27/cppcryptfs) | The encrypted vault | MIT |
| [Dokany](https://github.com/dokan-dev/dokany) | Showing the open vault as a drive | LGPL v3 and MIT |
| [Microsoft Edge WebView2](https://developer.microsoft.com/microsoft-edge/webview2) | Showing the window | BSD 3-Clause |

The pictures of the street map come from [OpenFreeMap](https://openfreemap.org), with data from
[OpenMapTiles](https://openmaptiles.org) and [OpenStreetMap](https://www.openstreetmap.org/copyright).

HEVC, the format of iPhone photos, is covered by patents in some countries. Check whether you need a license before you
give this app to other people.
