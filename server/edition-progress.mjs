// Device locators stay relative to each file; only the catalog status uses the work position.
export function workStatusPercentage(file, percentage) {
  const quality = file?.quality;
  if (quality?.conversionKind === "zip-ocr-transcription")
    return Math.min(percentage, 1 - Number.EPSILON);
  if (quality?.conversionKind !== "pdf-to-epub") return percentage;
  let workPercentage = percentage;
  if (Number(quality.totalParts) > 1) {
    const { pageStart: start, pageEnd: end, sourcePages: total } = quality;
    if (
      Number.isInteger(start) &&
      Number.isInteger(end) &&
      Number.isInteger(total) &&
      start >= 1 &&
      end >= start &&
      end <= total
    )
      workPercentage = (start - 1 + (end - start + 1) * percentage) / total;
    else workPercentage = Math.min(percentage, 1 - Number.EPSILON);
  }
  return file.sourceCoverage && file.sourceCoverage !== "complete"
    ? Math.min(workPercentage, 1 - Number.EPSILON)
    : workPercentage;
}
