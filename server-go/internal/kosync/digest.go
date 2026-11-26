package kosync

import (
	"crypto/md5"
	"encoding/hex"
	"io"
)

type Digests struct{ Content, Filename string }

func DocumentDigests(file io.ReaderAt, name string) (Digests, error) {
	hash := md5.New()
	buffer := make([]byte, 1024)
	offset := int64(0)
	for i := 0; i < 12; i++ {
		n, err := file.ReadAt(buffer, offset)
		if err != nil && err != io.EOF {
			return Digests{}, err
		}
		if n == 0 {
			break
		}
		_, _ = hash.Write(buffer[:n])
		if offset == 0 {
			offset = 1024
		} else {
			offset *= 4
		}
	}
	return Digests{Content: hex.EncodeToString(hash.Sum(nil)), Filename: digest(name)}, nil
}
