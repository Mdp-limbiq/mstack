const meses = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"]

/** Cuántos días tiene ese mes. */
export const diasDelMes = (mes, anio) => new Date(anio, mes, 0).getDate()

/** Lee una fecha escrita `dd/mm/aaaa`, y no acepta una que no existe. */
export const leer = (texto) => {
  const partes = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(texto ?? "")
  if (partes === null) throw new Error(`«${texto ?? ""}» no es una fecha: se escribe dd/mm/aaaa`)
  const [dia, mes, anio] = partes.slice(1).map(Number)
  if (mes < 1 || mes > 12 || dia < 1 || dia > diasDelMes(mes, anio)) throw new Error(`${texto} no existe en el calendario`)
  return { dia, mes, anio }
}

export const conPalabras = ({ dia, mes, anio }) => `${dia} de ${meses[mes - 1]} de ${anio}`
