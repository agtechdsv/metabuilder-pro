/** Arquivo de anexo/download de um resultado de "Consultar dados": content em base64. */
export function buildAttachment(a: { format?: string; filename: string; dataset: any }): { filename: string; content: string; contentType: string }
