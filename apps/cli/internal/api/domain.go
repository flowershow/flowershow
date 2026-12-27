package api

import (
	"encoding/json"
	"fmt"
	"net/url"
)

// DomainRecord is one DNS record a custom domain needs. Name is relative to
// the registered domain ("@" for the domain itself), Host is the full name.
type DomainRecord struct {
	Type     string `json:"type"`
	Name     string `json:"name"`
	Host     string `json:"host"`
	Value    string `json:"value"`
	Purpose  string `json:"purpose"`
	Required bool   `json:"required"`
}

// SiteDomain is a site's custom domain (SiteDomain in @flowershow/api-contract).
// Status is one of "none", "pending_verification", "pending_dns", "active", "error".
type SiteDomain struct {
	SiteID        string         `json:"siteId"`
	Domain        *string        `json:"domain"`
	Status        string         `json:"status"`
	Message       string         `json:"message"`
	Verified      bool           `json:"verified"`
	DNSConfigured bool           `json:"dnsConfigured"`
	Live          bool           `json:"live"`
	URL           string         `json:"url"`
	Records       []DomainRecord `json:"records"`
}

func siteDomain(method, siteID string, body interface{}) (*SiteDomain, error) {
	resp, err := Request(method, fmt.Sprintf("/api/sites/id/%s/domain", url.PathEscape(siteID)), body)
	if err != nil {
		return nil, fmt.Errorf("could not reach Flowershow: %w", err)
	}
	defer resp.Body.Close()
	if !isOK(resp) {
		return nil, apiError(resp)
	}
	var result SiteDomain
	if err := json.NewDecoder(resp.Body).Decode(&result); err != nil {
		return nil, err
	}
	return &result, nil
}

// GetSiteDomain checks the site's custom domain now.
func GetSiteDomain(siteID string) (*SiteDomain, error) {
	return siteDomain("GET", siteID, nil)
}

// SetSiteDomain sets or replaces the site's custom domain.
func SetSiteDomain(siteID, domain string) (*SiteDomain, error) {
	return siteDomain("PUT", siteID, map[string]string{"domain": domain})
}

// RemoveSiteDomain removes the site's custom domain, if it has one.
func RemoveSiteDomain(siteID string) (*SiteDomain, error) {
	return siteDomain("DELETE", siteID, nil)
}
