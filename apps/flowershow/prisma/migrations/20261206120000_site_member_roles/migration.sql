-- Private sites PR 1a: add the new member roles. New invites and members are
-- written as ADMIN by the app; the column defaults stay EDITOR for now.
ALTER TYPE "SiteMemberRole" ADD VALUE 'VIEWER' BEFORE 'EDITOR';
ALTER TYPE "SiteMemberRole" ADD VALUE 'COMMENTER' BEFORE 'EDITOR';
ALTER TYPE "SiteMemberRole" ADD VALUE 'ADMIN';
