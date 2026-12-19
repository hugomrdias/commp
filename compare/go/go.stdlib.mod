module github.com/hugomrdias/commp/compare/go

go 1.25.0

require (
	github.com/filecoin-project/go-fil-commp-hashhash v0.5.1-0.20261217130608-62482743c545
	github.com/klauspost/cpuid/v2 v2.2.4
	golang.org/x/sys v0.47.0
)

require (
	github.com/minio/sha256-simd v1.0.1 // indirect
	golang.org/x/xerrors v0.0.0-20240903120638-7835f813f4da // indirect
)

replace github.com/minio/sha256-simd => ./sha256stdlib
