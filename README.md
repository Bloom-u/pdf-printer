# PrintStacker

<div align="center">

A modern, elegant PDF batch printing tool for macOS.

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![Tauri](https://img.shields.io/badge/Tauri-2.0-FFC131?logo=tauri)](https://tauri.app/)
[![Rust](https://img.shields.io/badge/Rust-000000?logo=rust)](https://www.rust-lang.org/)

</div>

## Features

- **Batch Printing** - Print multiple PDFs and images (JPG, PNG) in one go
- **Drag & Drop** - Simply drag files or folders into the app
- **Queue Management** - Pause, resume, and cancel print jobs
- **Per-File Settings** - Customize print settings for individual files or apply globally
- **Real-time Progress** - Track print job status with live updates
- **Smart Printer Detection** - Automatically finds and selects your default printer

## Print Settings

- **Copies** - 1-99 copies
- **Duplex** - Single-sided or double-sided printing
- **Paper Size** - A4 or Letter
- **Color Mode** - Color or grayscale
- **Scaling** - Fit to page, actual size, or shrink only
- **Page Range** - Print all pages or custom range (e.g., `1-3,5,7-9`)

## Requirements

- macOS 12.0 (Monterey) or later
- A configured printer (CUPS-based)

## Installation

### From Source

```bash
# Clone the repository
git clone https://github.com/Bloom-u/pdf-printer.git
cd pdf-printer

# Install dependencies
npm install

# Run in development mode
npm run tauri dev

# Build for production
npm run tauri build
```

The built app will be located at `src-tauri/target/release/bundle/macos/PrintStacker.app`.

### Download Release (Coming Soon)

Download the latest `.dmg` file from the [Releases](https://github.com/Bloom-u/pdf-printer/releases) page.

## Usage

1. **Add Files**
   - Click "Select Files" to pick individual PDFs or images
   - Click "Select Folder" to import all supported files from a directory
   - Drag and drop files or folders directly into the drop zone

2. **Configure Settings**
   - Select a printer from the dropdown
   - Adjust print settings (copies, duplex, paper size, color, scaling, page range)
   - Click on a file in the queue to set custom settings for that file only

3. **Print**
   - Click "Start Print" to begin the batch print job
   - Use "Pause" to temporarily stop and "Cancel" to abort
   - Monitor progress in real-time

## Development

PrintStacker is built with:

- **Frontend**: TypeScript + Vite
- **Backend**: Rust + Tauri 2.0
- **macOS Integration**: PDFKit, Cocoa (via objc2)

### Project Structure

```
pdf-printer/
├── src/                    # Frontend source
│   ├── lib/               # Utility libraries
│   └── main.ts            # Main application logic
├── src-tauri/             # Rust backend
│   ├── src/
│   │   └── lib.rs        # Tauri commands (print, list printers, etc.)
│   ├── icons/            # App icons
│   └── Cargo.toml        # Rust dependencies
└── index.html            # HTML template
```

### Key Commands

| Command | Description |
|---------|-------------|
| `npm run dev` | Start development server |
| `npm run build` | Build frontend for production |
| `npm run tauri dev` | Run Tauri in development mode |
| `npm run tauri build` | Build production app bundle |

## License

MIT License - see [LICENSE](LICENSE) for details.

## Contributing

Contributions are welcome! Please feel free to submit a Pull Request.

## Acknowledgments

Built with [Tauri](https://tauri.app/) - a framework for building tiny, fast binaries for all major platforms.
