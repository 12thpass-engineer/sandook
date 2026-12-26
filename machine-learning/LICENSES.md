# Licences of what is in this folder and of the models

This is a record of what the makers state, not legal advice.

## The program

| Part | Licence |
| --- | --- |
| Immich's machine learning, changed by `windows.patch`, and `immich_model` | [AGPL-3.0](https://github.com/immich-app/immich/blob/main/LICENSE) ([immich_model](https://github.com/immich-app/ml-models/blob/main/LICENSE)) |
| Python, from [python-build-standalone](https://github.com/astral-sh/python-build-standalone) | PSF licence and those of its parts |
| Python packages | in the `*.dist-info` folder of each, under `python\Lib\site-packages` |
| `msvcp140*.dll`, `vcruntime140*.dll` | Microsoft's, from the folder of files that Visual Studio lets programs include |

## The models that are used

| Model | For | Stated licence | What to know |
| --- | --- | --- | --- |
| [YuNet](https://github.com/opencv/opencv_zoo/tree/main/models/face_detection_yunet) | finding faces | [MIT](https://github.com/opencv/opencv_zoo/blob/main/models/face_detection_yunet/LICENSE) | trained with the WIDER FACE pictures |
| [AuraFace](https://huggingface.co/fal/AuraFace-v1), only `glintr100.onnx` | telling faces apart | [Apache-2.0](https://huggingface.co/fal/AuraFace-v1/blob/main/LICENSE.md) | its makers say it was trained on commercially and publicly available data, to be used commercially |
| SigLIP 2, [B/32 at 256](https://huggingface.co/google/siglip2-base-patch32-256) or [B/16 at 224](https://huggingface.co/google/siglip2-base-patch16-224), as [Immich](https://huggingface.co/immich-app/ViT-B-32-SigLIP2-256__webli) prepared it | search by words | [Apache-2.0](https://huggingface.co/timm/ViT-B-32-SigLIP2-256) | from Google |

## The models that must not be used in something that is sold

- **`buffalo_l`, `buffalo_m`, `buffalo_s` and `antelopev2`**, which Immich uses for faces: InsightFace allows its models for
  [non-commercial research only](https://github.com/deepinsight/insightface#license).
- **`scrfd_10g_bnkps.onnx` in the AuraFace download.** It is the same file, byte for byte, as the face finder in
  `buffalo_l` (SHA-256 `5838f7fe053675b1c7a08b633df49e7af5495cee0493c7dcf6697200b85b5b91`). That is why YuNet finds the faces here.
