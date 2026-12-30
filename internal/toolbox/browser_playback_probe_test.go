package toolbox

import "testing"

func TestBrowserMediaProbeSkipsArtwork(t *testing.T) {
	info, err := parseBrowserMediaProbe([]byte(`{
		"format":{"duration":"13.75","format_name":"mov,mp4"},
		"streams":[
			{"codec_type":"video","codec_name":"mjpeg","width":160,"height":90,"disposition":{"attached_pic":1}},
			{"codec_type":"video","codec_name":"mjpeg","width":320,"height":180,"disposition":{"timed_thumbnails":1}},
			{"codec_type":"video","codec_name":"png","width":200,"height":200,"disposition":{"still_image":1}},
			{"codec_type":"audio","codec_name":"aac","channels":2},
			{"codec_type":"video","codec_name":"hevc","pix_fmt":"yuv420p10le","width":3840,"height":2160}
		]
	}`))
	if err != nil || info.Width != 3840 || info.Height != 2160 || info.VideoCodec != "hevc" || info.AudioCodec != "aac" || info.Duration != 13.75 || info.PixelFormat != "yuv420p10le" {
		t.Fatal(info, err)
	}
	if _, err := parseBrowserMediaProbe([]byte(`{"streams":[{"codec_type":"video","codec_name":"mjpeg","disposition":{"attached_pic":1}}]}`)); err == nil {
		t.Fatal("cover alone was treated as a movie")
	}
	if _, err := parseBrowserMediaProbe([]byte(`{"streams":[{"codec_type":"video","codec_name":"h264","width":40000,"height":20000}]}`)); err == nil {
		t.Fatal("oversized frame accepted")
	}
}
