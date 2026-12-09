/**
 * Erro cuja mensagem pode ser mostrada ao pesquisador em linguagem simples.
 */
export class UserFacingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UserFacingError';
  }
}
