package main

type browserDiskUsage struct {
	Total, Free uint64
}

func availableBrowserDiskUsage(total, free uint64) *browserDiskUsage {
	if total == 0 || free > total {
		return nil
	}
	return &browserDiskUsage{Total: total, Free: free}
}
