package kosync

import (
	"net"
	"reflect"
	"testing"
)

func TestSyncAddressesAdvertisesOnlyActivePrivateIPv4(t *testing.T) {
	const active = net.FlagUp | net.FlagRunning
	interfaces := []net.Interface{
		{Index: 4, Flags: active},
		{Index: 5, Flags: net.FlagUp},
		{Index: 6, Flags: net.FlagRunning},
		{Index: 7, Flags: active | net.FlagLoopback},
		{Index: 3, Flags: active},
	}
	cidr := func(raw string) net.Addr {
		ip, network, err := net.ParseCIDR(raw)
		if err != nil {
			t.Fatal(err)
		}
		network.IP = ip
		return network
	}
	addresses := map[int][]net.Addr{
		4: {cidr("10.1.0.2/24"), cidr("fd00::2/64")},
		5: {cidr("172.18.0.1/16")},
		6: {cidr("192.168.100.1/24")},
		7: {cidr("10.123.0.1/24")},
		3: {cidr("10.1.0.2/24"), cidr("192.168.0.3/24"), cidr("192.0.2.1/24")},
	}
	got := syncAddresses("4318", interfaces, func(iface *net.Interface) ([]net.Addr, error) {
		return addresses[iface.Index], nil
	})
	want := []string{"http://10.1.0.2:4318", "http://192.168.0.3:4318"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("addresses = %v, want %v", got, want)
	}
}
