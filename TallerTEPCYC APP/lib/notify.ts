/**
 * Un solo lugar para todo lo que sale por WhatsApp desde una orden:
 * abrir el chat, avisar el estado y mandar el recibo en PDF.
 * Si el WhatsApp del taller no está vinculado, se usa wa.me como respaldo
 * (aviso con botón «Enviar a mano» y enlace fijo en la ficha de la orden).
 */
import { toast } from 'sonner'
import { BUSINESS } from './business'
import { buildReceiptMessage, buildStatusMessage, buildWhatsAppUrl, hasWebsiteCard } from './whatsapp'
import { WaOfflineError, WaThrottleError, blobToDataUrl, waSendDocument, waSendOrder } from './wa'
import { downloadReceiptPdf, type ReceiptDelivery } from './receipt-pdf'
import type { ReceiptType } from '@/components/receipts/receipt-document'
import type { Order } from './types'

function digits(phone: string) {
  const d = phone.replace(/\D/g, '')
  return d.startsWith(BUSINESS.countryCode) ? d : `${BUSINESS.countryCode}${d}`
}

function firstName(order: Order) {
  return order.customer.name.trim().split(/\s+/)[0] || 'el cliente'
}

/** Enlace al chat del cliente, sin mensaje escrito. */
export function chatUrl(phone: string) {
  return `https://wa.me/${digits(phone)}`
}

/** ¿La orden tiene un WhatsApp al que se le pueda escribir? */
export function hasCustomerPhone(order: Pick<Order, 'customer'>) {
  return order.customer.phone.replace(/\D/g, '').length >= 7
}

/**
 * Enlace wa.me con el aviso del estado ya escrito, para mandarlo a mano desde el
 * WhatsApp del celular cuando el del taller está desconectado.
 */
export function manualStatusUrl(order: Order) {
  return buildWhatsAppUrl(order.customer.phone, buildStatusMessage(order, order.status, { link: true }))
}

/** Avisa el estado actual de la orden. Devuelve true si salió desde el servidor. */
export async function notifyStatus(order: Order, { includePhotos = false } = {}) {
  const message = buildStatusMessage(order)
  const fallback = () => {
    window.open(manualStatusUrl(order), '_blank', 'noopener,noreferrer')
  }
  // Después de esperar al servidor el navegador suele bloquear `window.open`
  // (sobre todo en el celular): el botón del aviso es un toque nuevo y sí abre.
  const manualAction = { label: 'Enviar a mano', onClick: fallback }
  try {
    const result = await waSendOrder({
      orderId: order.id,
      phone: order.customer.phone,
      message,
      includePhotos,
      cardUrl: hasWebsiteCard(order.status) ? BUSINESS.website : undefined,
    })
    toast.success(`Aviso enviado a ${firstName(order)}`, {
      description: result.photos > 0 ? `Con ${result.photos} foto${result.photos === 1 ? '' : 's'} del equipo` : undefined,
    })
    return true
  } catch (error) {
    const reason =
      error instanceof WaThrottleError
        ? error.message
        : error instanceof WaOfflineError
          ? 'El WhatsApp del taller no está conectado.'
          : error instanceof Error
            ? error.message
            : 'No se pudo enviar el aviso.'
    toast.warning(`El aviso a ${firstName(order)} no salió solo`, {
      description: `${reason} Envíalo a mano: se abre WhatsApp con el mensaje ya escrito.`,
      action: manualAction,
      duration: 20_000,
    })
    return false
  }
}

/**
 * Recibo «a mano», sin el WhatsApp del taller: descarga el PDF y abre el chat del
 * cliente con el mensaje del recibo ya escrito, para enviarlo y adjuntar el PDF.
 * Llamar directo desde el clic (el PDF ya debe estar preparado) para que el
 * navegador no bloquee la descarga ni la apertura del chat.
 */
export function shareReceiptManually(order: Order, type: ReceiptType, delivery: ReceiptDelivery) {
  downloadReceiptPdf(delivery)
  const label = type === 'entrega' ? 'Factura descargada' : 'Recibo descargado'
  if (!hasCustomerPhone(order)) {
    toast.info(`${label} en PDF: la orden no tiene WhatsApp registrado.`)
    return
  }
  window.open(delivery.url, '_blank', 'noopener,noreferrer')
  toast.info(`${label} en PDF`, { description: 'Adjúntalo en el chat del cliente, debajo del mensaje.' })
}

/** Manda el recibo en PDF al chat del cliente; si no se puede, lo descarga. */
export async function sendReceipt(order: Order, type: ReceiptType, delivery: ReceiptDelivery) {
  if (!order.customer.phone) {
    downloadReceiptPdf(delivery)
    toast.info('PDF descargado: la orden no tiene WhatsApp registrado.')
    return false
  }
  try {
    await waSendDocument({
      phone: order.customer.phone,
      fileName: delivery.fileName,
      dataUrl: await blobToDataUrl(delivery.blob),
      caption: buildReceiptMessage(order, type),
    })
    toast.success(`${type === 'entrega' ? 'Factura' : 'Recibo'} enviado a ${firstName(order)}`)
    return true
  } catch (error) {
    const reason =
      error instanceof WaThrottleError
        ? error.message
        : error instanceof WaOfflineError
          ? 'El WhatsApp del taller no está conectado.'
          : error instanceof Error
            ? error.message
            : 'No se pudo enviar.'
    toast.warning(`El ${type === 'entrega' ? 'recibo de entrega' : 'recibo'} no salió solo`, {
      description: `${reason} Envíalo a mano desde tu WhatsApp.`,
      action: { label: 'Enviar a mano', onClick: () => shareReceiptManually(order, type, delivery) },
      duration: 20_000,
    })
    return false
  }
}
