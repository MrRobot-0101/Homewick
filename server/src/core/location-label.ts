/** "BS1 4DJ, Bristol" → "Bristol"; a name that is only a postcode, or its first part, becomes ''. */
export function withoutPostcode(name: string): string {
  return name
    .replace(/\b(?:GIR\s*0AA|[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2})\b/gi, '')
    .replace(/^\s*[A-Z]{1,2}\d[A-Z\d]?\s*(?=,|$)/i, '')
    .replace(/^[\s,]+|[\s,]+$/g, '');
}
