# Faces and search by words on Windows

Immich's own machine learning service, without Docker. `build.ps1` makes one folder that can be put anywhere, also where it
can't be changed. It needs no Python on the computer. `windows.patch` holds the changes to Immich's code, and `LICENSES.md`
what each part and model allows.

## Fetch the models

    python\python.exe -X utf8 -m sandook_ml fetch --models FOLDER [--model NAME]...

Fetches 1.4 GB, checks every file and goes on where it stopped. Each line it prints is JSON: `{"file", "done", "total"}`.
It ends with 0 when everything is there, so it can be run again at any time. Without `--model` it takes the two defaults:
`ViT-B-32-SigLIP2-256__webli` for words and `sandook-faces`. After the first use the folder is about 3.1 GB, as the service keeps
a copy of the models that is made for the processor. That copy (the `cpu` folders) may be deleted while the service is not running.

## Start, check and stop

    python\python.exe -X utf8 -m sandook_ml serve --models FOLDER --port PORT --threads 2 --stop-with-stdin

- **Start** it without a window (`windowsHide` in Node, `CREATE_NO_WINDOW` elsewhere), and with a pipe for stdin. It needs no
  environment variables, and ignores those of other Python and Immich installations.
- **Check:** `GET http://127.0.0.1:PORT/ping` answers `pong`. The models load at the first use.
- **Stop:** close its stdin, and it ends by itself. That also happens when the program that started it crashes.
- It ends with 2 when no models are there, and 3 when the port is taken.
- Its log goes to stdout and stderr, which have to be read or sent to a file.
- `--threads` counts for one picture and `--parallel` (1) is how many run at once, so together they limit the processor.
- `--unload-after` (300) is after how many seconds without use a model leaves the memory.

It only listens on 127.0.0.1 and refuses requests from web pages. There is no password.

## Settings for Immich's server

    IMMICH_CONFIG_MACHINE_LEARNING_ENABLED=true
    IMMICH_CONFIG_MACHINE_LEARNING_URLS=http://127.0.0.1:PORT
    IMMICH_CONFIG_MACHINE_LEARNING_CLIP_MODEL_NAME=ViT-B-32-SigLIP2-256__webli
    IMMICH_CONFIG_MACHINE_LEARNING_FACIAL_RECOGNITION_MODEL_NAME=sandook-faces
    IMMICH_CONFIG_MACHINE_LEARNING_FACIAL_RECOGNITION_MAX_DISTANCE=0.65
    IMMICH_CONFIG_MACHINE_LEARNING_OCR_ENABLED=false
    IMMICH_CONFIG_MACHINE_LEARNING_DUPLICATE_DETECTION_ENABLED=false

A setting given this way can't be changed on the website. Reading text in pictures (OCR) is off because its models are not fetched.
Immich's usual distance of 0.5 is for another face model and leaves out photos with this one.
