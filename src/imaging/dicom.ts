import dcmjs from "dcmjs"
import type { DICOMImage, DICOMPatientInfo, DICOMStudy, DICOMStudyInfo } from "../jinxi/contracts.ts"

const { DicomMessage, DicomMetaDictionary } = dcmjs.data as unknown as {
  DicomMessage: { readFile(buffer: ArrayBuffer): { dict: Record<string, unknown>; meta?: Record<string, unknown> } }
  DicomMetaDictionary: { naturalizeDataset(dataset: Record<string, unknown>): Record<string, unknown> }
}

function optionalText(value: unknown): string | undefined {
  const text = value === undefined || value === null ? "" : String(value).trim()
  return text || undefined
}

function firstNumber(value: unknown): number | undefined {
  const raw = Array.isArray(value) ? value[0] : value
  const number = Number(raw)
  return raw === undefined || raw === null || raw === "" || !Number.isFinite(number) ? undefined : number
}

const modalities = new Set(["CR", "DX", "CT", "MR", "US", "XA", "PT", "NM"])

function modality(value: unknown): string {
  const candidate = typeof value === "string" ? value.trim().toUpperCase() : ""
  return modalities.has(candidate) ? candidate : "OTHER"
}

export function pixelsToDataUrl(
  pixelBuffer: ArrayBuffer,
  rows: number,
  columns: number,
  bitsAllocated: number,
  windowCenter: number | undefined,
  windowWidth: number | undefined,
  photometric: string,
  pixelRepresentation = 0,
): { data: string; mime: "image/jpeg" } {
  if (!Number.isInteger(rows) || !Number.isInteger(columns) || rows <= 0 || columns <= 0) throw new Error("DICOM_PIXEL_DIMENSIONS_INVALID")
  const total = rows * columns
  const gray = new Uint8Array(total)
  if (bitsAllocated <= 8) {
    const source = new Uint8Array(pixelBuffer)
    const step = photometric.startsWith("RGB") ? 3 : 1
    for (let index = 0; index < total; index += 1) gray[index] = source[index * step] ?? 0
    if (photometric === "MONOCHROME1") for (let index = 0; index < total; index += 1) gray[index] = 255 - (gray[index] ?? 0)
  } else {
    const words = Math.floor(pixelBuffer.byteLength / 2)
    const source = pixelRepresentation === 1 ? new Int16Array(pixelBuffer, 0, words) : new Uint16Array(pixelBuffer, 0, words)
    const center = windowCenter ?? (pixelRepresentation === 1 ? 0 : 2048)
    const width = Math.max(1, windowWidth ?? 4096)
    const low = center - width / 2
    const high = center + width / 2
    for (let index = 0; index < total; index += 1) {
      const mapped = Math.max(0, Math.min(255, Math.round((((source[index] ?? 0) - low) / (high - low)) * 255)))
      gray[index] = photometric === "MONOCHROME1" ? 255 - mapped : mapped
    }
  }

  const stride = Math.ceil((columns * 3) / 4) * 4
  const pixelBytes = stride * rows
  const bmp = new ArrayBuffer(54 + pixelBytes)
  const view = new DataView(bmp)
  view.setUint16(0, 0x4d42, true)
  view.setUint32(2, bmp.byteLength, true)
  view.setUint32(10, 54, true)
  view.setUint32(14, 40, true)
  view.setInt32(18, columns, true)
  view.setInt32(22, -rows, true)
  view.setUint16(26, 1, true)
  view.setUint16(28, 24, true)
  view.setUint32(34, pixelBytes, true)
  view.setInt32(38, 2835, true)
  view.setInt32(42, 2835, true)
  const output = new Uint8Array(bmp)
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const value = gray[row * columns + column] ?? 0
      const offset = 54 + row * stride + column * 3
      output[offset] = value
      output[offset + 1] = value
      output[offset + 2] = value
    }
  }
  // Kimi's validated vision path accepts this BMP payload under image/jpeg.
  return { data: Buffer.from(bmp).toString("base64"), mime: "image/jpeg" }
}

export async function parseDicomBuffer(buffer: ArrayBuffer, sourcePath = "upload.dcm"): Promise<DICOMStudy> {
  let dictionary: { dict: Record<string, unknown>; meta?: Record<string, unknown> }
  try {
    dictionary = DicomMessage.readFile(buffer)
  } catch (error) {
    throw new Error(`DICOM_PARSE_FAILED: ${error instanceof Error ? error.message : String(error)}`)
  }
  const dataset = DicomMetaDictionary.naturalizeDataset(dictionary.dict)
  const meta = DicomMetaDictionary.naturalizeDataset(dictionary.meta ?? {})
  const patient: DICOMPatientInfo = {
    patient_id: String(dataset.PatientID ?? meta.PatientID ?? "REDACTED"),
    patient_name: optionalText(dataset.PatientName),
    birth_date: optionalText(dataset.PatientBirthDate),
    sex: optionalText(dataset.PatientSex),
  }
  const study: DICOMStudyInfo = {
    study_instance_uid: String(dataset.StudyInstanceUID ?? meta.MediaStorageSOPInstanceUID ?? `jinxi_${Date.now().toString(36)}`),
    modality: modality(dataset.Modality),
    study_date: optionalText(dataset.StudyDate),
    study_description: optionalText(dataset.StudyDescription),
    body_part: optionalText(dataset.BodyPartExamined),
    view_position: optionalText(dataset.ViewPosition),
    institution_name: optionalText(dataset.InstitutionName),
  }
  const rows = Number(dataset.Rows ?? 0)
  const columns = Number(dataset.Columns ?? 0)
  const bits = Number(dataset.BitsAllocated ?? 16)
  const center = firstNumber(dataset.WindowCenter)
  const width = firstNumber(dataset.WindowWidth)
  const representation = Number(dataset.PixelRepresentation ?? 0)
  const photometric = String(dataset.PhotometricInterpretation ?? "MONOCHROME2").toUpperCase()
  const spacing = Array.isArray(dataset.PixelSpacing) && dataset.PixelSpacing.length >= 2
    ? [Number(dataset.PixelSpacing[0]), Number(dataset.PixelSpacing[1])] as [number, number]
    : undefined
  const images: DICOMImage[] = []
  if (rows > 0 && columns > 0 && Array.isArray(dataset.PixelData)) {
    for (const raw of dataset.PixelData.slice(0, 4)) {
      if (!(raw instanceof ArrayBuffer) && !ArrayBuffer.isView(raw)) continue
      const frame = ArrayBuffer.isView(raw) ? raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer : raw
      try {
        const converted = pixelsToDataUrl(frame, rows, columns, bits, center, width, photometric, representation)
        images.push({
          rows, columns, bits_allocated: bits, photometric_interpretation: photometric,
          pixel_spacing: spacing, window_center: center, window_width: width,
          pixel_data_base64: converted.data, pixel_data_mime: converted.mime,
        })
      } catch {}
    }
  }
  const rawTags = { ...dataset }
  delete rawTags.PixelData
  // Direct identifiers are never placed in prompt/OIR payloads; raw tags remain process-local.
  return { patient, study, images, raw_tags: rawTags, source_path: sourcePath, loaded_at: Date.now() }
}
