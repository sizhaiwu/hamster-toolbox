package toolbox

import (
	"context"
	"errors"
	"os"
)

// BrowserSizedImageThumbnail keeps the same pinned input, format allowlist
// and resource limits as BrowserImageThumbnail, with a square bounding box.
func BrowserSizedImageThumbnail(ctx context.Context, program string, input *os.File, format string, side int) ([]byte, error) {
	if side < 1 || side > 512 {
		return nil, errors.New("缩略图尺寸无效")
	}
	return browserImageRaster(ctx, program, input, format, side, side, 78)
}
