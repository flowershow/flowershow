package api

import (
	"encoding/json"
	"fmt"
)

// CheckoutRequest asks for a payment link. Plan is "premium" (one site, SiteID
// required), "unlimited" or "ultra" (the whole account). Interval is "month"
// or "year".
type CheckoutRequest struct {
	Plan     string `json:"plan"`
	Interval string `json:"interval"`
	SiteID   string `json:"siteId,omitempty"`
}

// CheckoutResponse is CreateCheckoutResponse in @flowershow/api-contract.
// CheckoutURL is nil when AlreadyPremium.
type CheckoutResponse struct {
	Plan           string   `json:"plan"`
	Interval       string   `json:"interval"`
	SiteID         *string  `json:"siteId"`
	AlreadyPremium bool     `json:"alreadyPremium"`
	CheckoutURL    *string  `json:"checkoutUrl"`
	Amount         *float64 `json:"amount"`
	Currency       *string  `json:"currency"`
	ExpiresAt      *string  `json:"expiresAt"`
	EndsAt         *string  `json:"endsAt"`
}

// CreateCheckout gets a payment link. It never charges: a person confirms the
// payment on Stripe's page.
func CreateCheckout(req CheckoutRequest) (*CheckoutResponse, error) {
	resp, err := Request("POST", "/api/billing/checkout", req)
	if err != nil {
		return nil, fmt.Errorf("could not reach Flowershow: %w", err)
	}
	defer resp.Body.Close()
	if !isOK(resp) {
		return nil, apiError(resp)
	}
	var result CheckoutResponse
	if err := json.NewDecoder(resp.Body).Decode(&result); err != nil {
		return nil, err
	}
	return &result, nil
}
