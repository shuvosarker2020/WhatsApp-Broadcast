// Real-time WebSocket connection using Socket.IO

const SocketClient = {
  socket: null,

  disconnect() {
    if (this.socket) {
      this.socket.disconnect();
      this.socket = null;
    }
  },

  init() {
    if (typeof io === 'undefined') {
      console.warn('Socket.IO library not loaded.');
      return;
    }

    const token = window.API ? API.getToken() : localStorage.getItem('wb_token');
    if (!token) {
      this.disconnect();
      return;
    }

    this.disconnect();
    const socketUrl = window.location.protocol === 'file:' ? 'http://localhost:4000' : undefined;
    this.socket = io(socketUrl, {
      auth: { token },
      withCredentials: true
    });

    this.socket.on('connect', () => {
      console.log('[Socket] Connected to server');
    });

    this.socket.on('connect_error', (err) => {
      console.warn('[Socket] Connection rejected:', err.message);
    });

    this.socket.on('disconnect', () => {
      console.log('[Socket] Disconnected from server');
    });

    // WhatsApp Engine Status Update
    this.socket.on('wa:status', (data) => {
      window.dispatchEvent(new CustomEvent('wa:status-change', { detail: data }));
    });

    // Admin-only Multi-User Sessions Overview Update
    this.socket.on('wa:sessions', (data) => {
      window.dispatchEvent(new CustomEvent('wa:sessions-change', { detail: data }));
    });

    // Broadcast Queue Events
    this.socket.on('broadcast:queued', (data) => {
      window.dispatchEvent(new CustomEvent('broadcast:queued', { detail: data }));
    });

    this.socket.on('broadcast:started', (data) => {
      window.dispatchEvent(new CustomEvent('broadcast:started', { detail: data }));
    });

    this.socket.on('broadcast:progress', (data) => {
      window.dispatchEvent(new CustomEvent('broadcast:progress', { detail: data }));
    });

    this.socket.on('broadcast:completed', (data) => {
      window.dispatchEvent(new CustomEvent('broadcast:completed', { detail: data }));
    });

    this.socket.on('broadcast:cancelled', (data) => {
      window.dispatchEvent(new CustomEvent('broadcast:cancelled', { detail: data }));
    });
  }
};

window.SocketClient = SocketClient;
