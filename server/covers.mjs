export function validateCrop(crop, size) {
  if (crop == null) return null;
  if (!crop || typeof crop !== "object")
    throw new Error("Recorte de capa inválido");
  const { x, y, width, height } = crop;
  if (
    ![x, y, width, height].every(
      (value) => typeof value === "number" && Number.isFinite(value),
    ) ||
    x < 0 ||
    y < 0 ||
    width <= 0 ||
    height <= 0 ||
    x + width > size.width ||
    y + height > size.height
  )
    throw new Error("Recorte de capa fora dos limites da imagem original");
  return { x, y, width, height };
}

export function cropMetadata(record) {
  const width = Number(record?.originalWidth || record?.width || 0);
  const height = Number(record?.originalHeight || record?.height || 0);
  if (!width || !height) return {};
  try {
    return {
      width,
      height,
      crop: validateCrop(record.crop, { width, height }),
    };
  } catch {
    return { width, height };
  }
}
