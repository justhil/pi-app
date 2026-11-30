export const SHOW_CHAT_PAGE_EVENT = 'pi-desktop:show-chat-page'

/** Leave a full-page view (Plugins) for the conversation, even when the clicked session is already current. */
export function showChatPage(): void {
  window.dispatchEvent(new Event(SHOW_CHAT_PAGE_EVENT))
}
