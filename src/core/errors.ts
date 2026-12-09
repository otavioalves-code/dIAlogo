/**
 * Erro cuja mensagem pode ser mostrada ao pesquisador em linguagem simples.
 */
export class UserFacingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UserFacingError';
  }
}

/** Mensagem única para material inexistente, usada em toda a fronteira do núcleo. */
export const MATERIAL_NOT_FOUND_MESSAGE =
  'Material de Pesquisa não encontrado neste projeto.';
