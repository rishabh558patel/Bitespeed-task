import express, { Request, Response } from 'express';
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();
const app = express();
app.use(express.json());

app.post('/identify', async (req: Request, res: Response): Promise<any> => {
    try {
        const { email, phoneNumber } = req.body;

        if (!email && !phoneNumber) {
            return res.status(400).json({ error: 'Email or phoneNumber is required' });
        }

        // 1. Fetch matching contacts
        const matchingContacts = await prisma.contact.findMany({
            where: {
                OR: Array.from(
                    [
                        email ? { email } : null,
                        phoneNumber ? { phoneNumber: phoneNumber.toString() } : null
                    ].filter(Boolean) as Array<{ email?: string, phoneNumber?: string }>
                )
            }
        });

        // Handle new customer case
        if (matchingContacts.length === 0) {
            const newContact = await prisma.contact.create({
                data: {
                    email,
                    phoneNumber: phoneNumber ? phoneNumber.toString() : null,
                    linkPrecedence: 'primary'
                }
            });

            return res.status(200).json({
                contact: {
                    primaryContatctId: newContact.id,
                    emails: newContact.email ? [newContact.email] : [],
                    phoneNumbers: newContact.phoneNumber ? [newContact.phoneNumber] : [],
                    secondaryContactIds: []
                }
            });
        }

        // 2. Discover cluster
        // First let's get all primaryIds from matching contacts to pull the whole tree
        const primaryIds = new Set(
            matchingContacts.map(c => c.linkPrecedence === 'primary' ? c.id : (c.linkedId as number))
        );

        const allRelatedContacts = await prisma.contact.findMany({
            where: {
                OR: [
                    { id: { in: Array.from(primaryIds) } },
                    { linkedId: { in: Array.from(primaryIds) } }
                ]
            }
        });

        allRelatedContacts.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());

        const truePrimary = allRelatedContacts[0];
        const secondaryContacts = allRelatedContacts.slice(1);

        // 3. Promote demoting of older primaries if the requests link multiple clusters
        for (const contact of secondaryContacts) {
            if (contact.linkPrecedence === 'primary') {
                await prisma.contact.update({
                    where: { id: contact.id },
                    data: {
                        linkPrecedence: 'secondary',
                        linkedId: truePrimary.id
                    }
                });
                contact.linkPrecedence = 'secondary';
                contact.linkedId = truePrimary.id;
            } else if (contact.linkedId !== truePrimary.id) {
                // Redirection of secondary nodes
                await prisma.contact.update({
                    where: { id: contact.id },
                    data: {
                        linkedId: truePrimary.id
                    }
                });
                contact.linkedId = truePrimary.id;
            }
        }

        // 4. Create new secondary if there is new information
        const currentEmails = new Set(allRelatedContacts.map(c => c.email).filter(Boolean));
        const currentPhones = new Set(allRelatedContacts.map(c => c.phoneNumber).filter(Boolean));

        const isNewEmail = email && !currentEmails.has(email);
        const isNewPhone = phoneNumber && !currentPhones.has(phoneNumber.toString());

        if (isNewEmail || isNewPhone) {
            const newContact = await prisma.contact.create({
                data: {
                    email,
                    phoneNumber: phoneNumber ? phoneNumber.toString() : null,
                    linkedId: truePrimary.id,
                    linkPrecedence: 'secondary'
                }
            });
            allRelatedContacts.push(newContact);
        }

        // 5. Construct response
        const responseEmailsSet = new Set<string>();
        const responsePhonesSet = new Set<string>();

        if (truePrimary.email) responseEmailsSet.add(truePrimary.email);
        if (truePrimary.phoneNumber) responsePhonesSet.add(truePrimary.phoneNumber);

        for (const c of allRelatedContacts) {
            if (c.email) responseEmailsSet.add(c.email);
            if (c.phoneNumber) responsePhonesSet.add(c.phoneNumber);
        }

        const secondaryContactIds = allRelatedContacts
            .filter(c => c.id !== truePrimary.id)
            .map(c => c.id);

        return res.status(200).json({
            contact: {
                primaryContatctId: truePrimary.id,
                emails: Array.from(responseEmailsSet),
                phoneNumbers: Array.from(responsePhonesSet),
                secondaryContactIds
            }
        });

    } catch (error) {
        console.error(error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
    console.log(`Server is running on port ${PORT}`);
});
