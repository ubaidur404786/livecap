# Third-party components

- **Speech model**: `model/` is converted from NVIDIA's
  [stt_fr_fastconformer_hybrid_large_pc](https://huggingface.co/nvidia/stt_fr_fastconformer_hybrid_large_pc)
  (CC-BY-4.0). Changes: CTC head only, exported to ONNX, weights quantized to int8.
- **ONNX Runtime Web** 1.31.1 (`vendor/ort/`), MIT License, © Microsoft Corporation.
- **English translation**: Chrome's built-in on-device Translator. Nothing is bundled for it.
