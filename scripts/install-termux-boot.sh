#!/data/data/com.termux/files/usr/bin/bash
set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BOOT_DIR="$HOME/.termux/boot"
BOOT_SCRIPT="$BOOT_DIR/start-samosa.sh"

mkdir -p "$BOOT_DIR"

cat > "$BOOT_SCRIPT" << BOOTEOL
#!/data/data/com.termux/files/usr/bin/bash
termux-wake-lock || true
cd "$PROJECT_DIR"
npm run service:start >> "$PROJECT_DIR/logs/termux-boot.log" 2>&1
BOOTEOL

chmod +x "$BOOT_SCRIPT"
echo "✅ Installed Termux:Boot startup script at $BOOT_SCRIPT"
