-- True for an account created while signing in to someone's site or opening an
-- invite: no welcome email and not on the contact list. Cleared when the person
-- gets a first site of their own, which adds them to the list.
ALTER TABLE "User" ADD COLUMN "signed_up_to_read" BOOLEAN NOT NULL DEFAULT false;
