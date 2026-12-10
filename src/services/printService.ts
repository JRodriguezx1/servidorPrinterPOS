import path, { join } from 'path';
import  fs from 'fs/promises';  //modulo de archivos con mejora asincrona
import { exec, spawn } from 'child_process';
import { promisify } from 'util';
import { InvoiceData, IPrintService, ListPrintersResponse, DevicePOS, PrintResponse, GarantiaFactura } from "types/PrintTypes";
import { ThermalPrinter, PrinterTypes, CharacterSet } from "node-thermal-printer";
import { randomUUID } from 'crypto';

//import { Printer } from '@node-escpos/core';
//import USB from '@node-escpos/usb-adapter';

//escpos.USB = USB;

interface PrintJob {
    id:string,
    nameShare: string,
    copies: number;
    build: (printer: ThermalPrinter)=> Promise<void>|void,  //el campo build es una funcion
    resolve: (value: PrintResponse)=>void,
    reject: (reason: any)=>void,
    onStarted?:()=>void;
    onFinished?:()=>void;
    onFailed?:(err:any)=>void;
}

export class printService implements IPrintService{

    private bufferLog:PrintResponse[] = [];
    private queue: PrintJob[] = []; //[{ campo: funcion() }, {}...]
    private isPrinting = false;
    protected filePath:string = path.join(process.cwd(), 'temp');
    protected execPromise = promisify(exec);


    async list(): Promise<any> {
        let printer = new ThermalPrinter({
            type: PrinterTypes.EPSON,  // O PrinterTypes.STAR
            interface: path.join(this.filePath, 'ticket.bin'), // El nombre en el Panel de Control
            characterSet: CharacterSet.PC852_LATIN2, // Configuración de acentos/eñes
            removeSpecialCharacters: false,
        });
        //Diseñamos el ticket 
        printer.alignCenter(); 
        printer.bold(true);
        printer.setTextSize(2, 2);
        printer.println("MI NEGOCIO\n"); 
        printer.bold(false);
        printer.setTextSize(1, 1);
        printer.alignLeft();
        printer.println("Calle Falsa 123\n"); 
        printer.drawLine(); 
        printer.alignLeft(); 
        printer.println("Producto Total\n"); 
        printer.newLine();
        printer.println("Hamb. Doble $10.00\n"); 
        printer.cut();
        // Abrir el cajón monedero
        //printer.openCashDrawer();
        try {
            await fs.mkdir(this.filePath, {recursive:true}); // Si ya existe la carpeta, no pasa nada (gracias a recursive: true)
            await printer.execute();
            const ticketFile = path.join(this.filePath, 'ticket.bin');
            const printerPath = "\\\\localhost\\CAJA";
            await this.execPromise(`cmd /c copy /b "${ticketFile}" "${printerPath}"`);
        } catch (er) {
            console.log('Error crítico en el proceso de impresión>>', er);
        }
    }


    //LISTAR TODAS LAS IMPRESORAS
    public async listPrinter(): Promise<ListPrintersResponse> {
        try {
            const {stdout} = await this.execPromise('powershell -Command "Get-CimInstance -ClassName Win32_Printer | Where-Object { $_.Shared -eq $true } | Select-Object Name, ShareName | ConvertTo-Json"');
            let printer = JSON.parse(stdout);
            if(!Array.isArray(printer))printer = [printer];
            if(printer.length>0){
                return {
                    ok: true,
                    data: printer,
                    message: 'Dispositivos compartidos: ',
                };
            }else{
                return {
                    ok: false,
                    data: [],
                    message: 'No hay dispositivos compartidos.',
                };
            }
        } catch (error) {
            return {
                ok: false,
                data: [],
                message: '❌ Error listando dispositivos: ',
            };
        }
    }


    //TEST DE IMPRESION
    public async testPrinter(nameShare:string, callbacks?:{onStarted?:()=>void; onFinished?:()=>void; onFailed?:(err:any)=>void;}): Promise<PrintResponse>{
        return new Promise((resolve, reject)=>{
            this.addToQueue(async (printer)=>{  //guarda funcion con el diseño del ticket
                printer.clear();
                // 1. Reset total de estilos
                printer.setTextNormal(); 
                // 2. Forzar fuente A o B (La B suele ser más pequeña y delgada)
                printer.setTypeFontB(); 
                // 3. Tamaño (0,0) es el más pequeño en algunas librerías, 
                // aunque (1,1) es el estándar. Prueba con ambos.
                printer.setTextSize(0, 0);
                // 4. Asegurar que el bold esté apagado justo antes de escribir
                printer.bold(false);
                printer.alignLeft();
                printer.println("Servidor de impresion node - v1.0.0");
                printer.newLine();
                printer.println("J2 Software POS Multisucursal."); 
                printer.cut();
            }, resolve, reject, nameShare, callbacks); //pasamos la promesa
        });
    }


    //VISUALIZAR ESTADO DE ULTIMA IMPRESION
    public async viewLog():Promise<PrintResponse|null>{
        if(this.bufferLog.length>0)
            return this.bufferLog[0];
        return null;
    }



    async ticketInvoice(nameShare:string, data:InvoiceData, copies: number = 1, callbacks?:{onStarted?:()=>void; onFinished?:()=>void; onFailed?:(err:any)=>void;}): Promise<PrintResponse>{
        let esEfectivo = false;
        return new Promise((resolve, reject)=>{
            this.addToQueue(async (printer)=>{  //guarda funcion con el diseño del ticket
                // ===============================
                // LOGO
                // ===============================
                printer.clear();
                printer.setTextNormal(); 
                printer.setTypeFontB(); // 👈 CLAVE
                printer.alignCenter();
                printer.setTextSize(0, 0);
                await printer.printImage(path.join(process.cwd(), "downloads", "logo.png"));
                printer.newLine();
                // ===============================
                // ENCABEZADO
                // ===============================
                printer.setTypeFontA(); 
                printer.bold(true);
                printer.println(data.negocio.toUpperCase());
                //printer.setTextSize(1, 1);
                printer.bold(false);
                printer.println(`NIT: ${data.nit}`);
                printer.println(data.direccion);
                printer.println(`Tel: ${data.telefono}`);
                //printer.drawLine();
                printer.newLine();
                // ===============================
                // ADQUIRIENTE SOLO SI ES FACTURA ELECTRONICA DE VENTA
                // ===============================
                if(data.tipoFactura === '1'){
                    printer.println(`Cliente: ${data.consumidorFinal.name}`);
                    printer.println(`NIT: ${data.consumidorFinal.identification_number}`);
                }
                // ===============================
                // DATOS FACTURA
                // ===============================
                printer.bold(true);
                printer.println(data.textFactura);
                printer.bold(false);
                printer.alignLeft();
                printer.println(`Factura: ${data.prefijo}-${data.consecutivo}`);
                printer.println(`Fecha de emision: ${data.fechaPago}`);
                printer.println(`Forma de pago: ${data.tipoventa}`);
                printer.println(`Caja: ${data.caja}`);
                printer.println(`Vendedor: ${data.vendedor}\n`);
                printer.alignCenter();
                printer.println(`---------------------------------`);
                // ===============================
                // CLIENTE
                // ===============================
                printer.alignCenter();
                printer.println(`Cliente: ${data.cliente.nombre} ${data.cliente.apellido}`);
                printer.println(`Documento: ${data.cliente.identificacion} - Tel: ${data.cliente.telefono}`);
                printer.println(`Direccion: ${data.cliente.data1}`);
                printer.alignCenter();
                printer.println(`---------------------------------`);
                printer.newLine();
                // ===============================
                // DETALLE PRODUCTOS
                // ===============================
                printer.bold(true);
                printer.tableCustom([
                    { text: "Cant", align: "LEFT", width: 0.15 },
                    { text: "P.Unit", align: "CENTER", width: 0.2 },
                    { text: "Desc", align: "CENTER", width: 0.3 },
                    { text: "Total", align: "CENTER", width: 0.2 },
                ]);
                printer.bold(false);

                data.items.forEach(item => {
                    printer.alignCenter();
                    printer.println(item.nombreproducto+(item.anotacion!=''?': '+item.anotacion:''));
                    printer.tableCustom([
                        { text: item.stock?.toString()||item.cantidad.toString(), align: "LEFT", width: 0.25 },
                        { text: `$${item.valorunidad}`, align: "LEFT", width: 0.3 },
                        //{ text: '$5.000', align: "RIGHT", width: 0.2 },
                        { text: `$${item.total.toLocaleString()}`, align: "RIGHT", width: 0.3 },
                    ]);
                });
                printer.newLine();
                printer.newLine();
                // ===============================
                // TOTALES
                // ===============================
                printer.alignRight();
                printer.println(`Subtotal: +$${Number(data.subtotal).toLocaleString()}`);
                printer.println(`Impuesto: $${Number(data.valorimpuestototal).toLocaleString()}`);
                printer.println(`Descuento: -$${Number(data.descuento).toLocaleString()}`);
                printer.newLine();
                printer.setTypeFontB();
                printer.setTextSize(1, 1);
                printer.bold(true);
                printer.println(`TOTAL: $ ${Number(data.total).toLocaleString()}`);
                printer.bold(false);
                printer.newLine();
                // ===============================
                // FORMA DE PAGO
                // ===============================
                printer.setTypeFontA();
                printer.setTextSize(0, 0);
                printer.alignCenter();
                printer.println("MEDIOS DE PAGO");
                printer.alignRight();
                data.mediospago.forEach((mp) => {
                    printer.println(`${mp.mediopago}: $${mp.valor.toLocaleString()}`);
                    if(mp.idmediopago === '1')esEfectivo = true;
                });
                printer.newLine();

                //OBSERVACION
                printer.alignLeft();
                printer.setTypeFontB();
                printer.println(`Observacion: ${data.observacion}`);

                printer.setTypeFontA();
                printer.setTextSize(0, 0);
                printer.alignCenter();
                printer.println(`==========================`);
                printer.newLine();
                /*printer.println(`Forma de pago: EFECTIVO`);
                printer.println(`Recibido: $30.000`);
                printer.println(`Cambio: $5.000`);*/

                // ===============================
                // INFO DE RESOLUCION DE FACTURACION ELECTRONICA DE VENTA SI APLICA
                // ===============================
                if(data.tipoFactura === '1'){
                    printer.printQR(data.link || 'https://catalogo-vpfe.dian.gov.co/User/SearchDocument', {cellSize: 7, correction: 'M', model: 2});
                    printer.newLine();
                    printer.println(`Resolución: ${data.resolucion.resolucion}, Rango desde: ${data.resolucion.rangoinicial} hasta ${data.resolucion.rangofinal}, Prefijo: ${data.resolucion.prefijo}, Vigencia: ${data.resolucion.fechafin}`);
                    printer.println(`CUFE: ${data.cufe || 'fe9c733f32770f5fcc4ef954f9ef663c54c752e6c07bdc144bb00627faadf9f648818da3e96ef8293547140fb1970d22'}`);
                    printer.newLine();
                    printer.newLine();
                }
                // ===============================
                // CONDICIONES DE GARANTIA
                // ===============================
                this.printWarranties(printer, data.garantias);
                // ===============================
                // FOOTER
                // ===============================
                printer.alignCenter();
                printer.setTypeFontB();
                printer.println("Generado por J2 Software POS punto de venta");
                printer.println("www.j2softwarepos.com");
                printer.println("NIT: 1094912099-5");

                esEfectivo?printer.openCashDrawer():'';
                printer.cut();
            }, resolve, reject, nameShare, callbacks, copies); //pasamos la promesa
        });
    }


    //Funcion para añadir a cola, addToQueue ahora acepta los callbacks de la promesa 3 parametros como funciones
    private addToQueue(builder: (printer: ThermalPrinter)=>Promise<void>|void, resolve: (value: PrintResponse)=>void, reject: (reason: any)=>void, nameShare:string, callbacks?: { onStarted?: () => void; onFinished?: () => void; onFailed?: (error: any) => void }, copies: number = 1):PrintJob{
        if(!Number.isInteger(copies) || copies < 1 || copies > 10)throw new Error('Cantidad de copias no válida');
        
        const job:PrintJob = { 
            id: randomUUID(),
            nameShare,
            copies,
            build: builder, //construccion de la impresion
            resolve,  //se guarda la referencia a la funcion resolve
            reject,
            onStarted: callbacks?.onStarted,
            onFinished: callbacks?.onFinished,
            onFailed: callbacks?.onFailed
        };
        this.queue.push(job); //en el campo build guarda funcion con el diseño del ticket y los callbacks de las promesas
        this.processQueue();
        return job;
    }


    private async processQueue() {
        if (this.isPrinting || this.queue.length === 0)return;
        this.isPrinting = true;

        const job = this.queue.shift();
        if(!job){
            this.isPrinting = false;
            return;
        }

        //job.onStarted && job.onStarted();

        const ticketFile = path.join(this.filePath, `ticket-${job.id}.bin`);

        try {
            this.validatePrinterName(job.nameShare);
            const printerPath = "\\\\localhost\\"+job.nameShare;
            this.safeCallback(job.onStarted);
            await fs.mkdir(this.filePath, {recursive:true}); // Si ya existe la carpeta, no pasa nada (gracias a recursive: true)

            let printer = new ThermalPrinter({
                    type: PrinterTypes.EPSON,  // O PrinterTypes.STAR
                    width: 48,
                    interface: path.join(this.filePath, `ticket-${job.id}.bin`),   //comentar esta linea si se usa: buffer = printer.getBuffer();
                    characterSet: CharacterSet.PC852_LATIN2, // Configuración de acentos/eñes o PC850_MULTILINGUAL
                    removeSpecialCharacters: false,
                });

            await job.build(printer); //ejecuta la funcion guardada
            /*const buffer = printer.getBuffer();
            // 3. Enviar el Buffer al spooler vía PowerShell mediante STDIN
            // Esto evita crear cualquier archivo en el disco.
            await this.sendBufferToPrinter(buffer, printerPath);*/

            //estas 4 lineas no van, si se activa el buffer anterior
            
            await printer.execute();
            for(let i = 0; i < job.copies; i++)
                await this.execPromise(`cmd /c copy /b "${ticketFile}" "${printerPath}"`, {timeout: 15000, windowsHide: true});

            const res = {
                ok: true,
                jobId: job.id,
                message: 'Trabajo enviado a la impresora correctamente',
                timestamp: new Date()
            }

            // --- ÉXITO ---
            job.resolve(res);  //Llamamos a la función resolve que guardamos antes y le pasamos PrintResponse
            this.bufferLog[0] = res;
            this.safeCallback(job.onFinished);

        } catch (er) {
            console.log('Error crítico en el proceso de impresión>>', er);
            const res = {
                ok: false,
                jobId: job.id,
                message: `Error: ${er}`,
                timestamp: new Date()
            }
                job.reject(res); // Resolvemos con ok: false para indicar fallo controlado
                this.bufferLog[0] = res;
                this.safeCallback(job.onFailed, er);
        }finally{
            try {
                await fs.unlink(ticketFile);
            } catch (er) { 
            }finally {
                this.isPrinting = false;
                // 🔥 procesa siguiente automáticamente
                void this.processQueue();
            }
        }

    }


    async openCashDrawer(nameShare:string):Promise<boolean>{
        let printer = new ThermalPrinter({
            type: PrinterTypes.EPSON,  // O PrinterTypes.STAR
            interface: path.join(this.filePath, 'openCashDrawer.bin'), // El nombre en el Panel de Control
            characterSet: CharacterSet.PC852_LATIN2, // Configuración de acentos/eñes
            removeSpecialCharacters: false,
        });
        // Abrir el cajón monedero
        printer.openCashDrawer();
        try {
            await fs.mkdir(this.filePath, {recursive:true}); // Si ya existe la carpeta, no pasa nada (gracias a recursive: true)
            await printer.execute();
            const ticketFile = path.join(this.filePath, 'openCashDrawer.bin');
            const printerPath = "\\\\localhost\\"+nameShare;
            await this.execPromise(`cmd /c copy /b "${ticketFile}" "${printerPath}"`);
            //await fs.unlink(ticketFile);
            return true;
        } catch (er) {
            console.log('Error crítico en el proceso de apertura del cajon monedero>>', er);
            return false;
        }
    }


    public async statushardware(nameShare:string):Promise<PrintResponse>{
        try {
            const { stdout } = await this.execPromise(`powershell -Command "Get-Printer -Name '${nameShare}' | Select-Object -ExpandProperty PrinterStatus"`);
            const status = stdout.trim();
            if (status === 'Normal' || status === '3') { //lista para imprimir
                return {
                    ok: true,
                    jobId: '',
                    message: `Lista para imprimir`,
                    timestamp: new Date()
                };
            }
            return {
                ok: false,
                jobId: '',
                message: `Error: Offline/Desconocido`,
                timestamp: new Date()
            };
        } catch (error) {
            return {
                ok: false,
                jobId: '',
                message: `Error: La impresora ni siquiera existe o está offline`,
                timestamp: new Date()
            };
        }
    }

    /*private sendBufferToPrinter(buffer: Buffer, printerName: string): Promise<void> {
        return new Promise((resolve, reject) => {
            // Comando para que PowerShell reciba bytes de la entrada estándar y los mande a la impresora
            const child = spawn('powershell', [
                '-Command',
                `$input | Out-Printer -Name "${printerName}"`
            ]);

            child.stdin.write(buffer);
            child.stdin.end();

            child.on('close', (code) => {
                if (code === 0) resolve();
                else reject(new Error(`PowerShell salió con código ${code}`));
            });

            child.on('error', (err) => reject(err));
        });
    }*/

    async ticketCredito(nameShare: string, print: InvoiceData): Promise<any> {

        
       
    }


    private printWarranties(printer: ThermalPrinter, warranties?: GarantiaFactura[]): void {
        if(!warranties?.length)return;
        // Configuración de la sección
        printer.setTypeFontB();
        printer.setTextSize(0, 0);
        printer.alignCenter();

        printer.bold(true);
        printer.println("CONDICIONES DE GARANTIA");
        printer.bold(false);
        printer.newLine();

        warranties.forEach((warranty, index) => {
            printer.alignLeft();
            // Título de la garantía
            printer.bold(true);
            printer.println(warranty.titulo.trim());
            printer.bold(false);

            // Duración
            const duration = this.formatWarrantyDuration(warranty.duracion, warranty.unidad_duracion);
            if(duration)printer.println(`Tiempo de garantia: ${duration}`);
            // Productos asociados
            if(warranty.productos.length > 0){
                printer.bold(true);
                printer.println("Aplica para:");
                printer.bold(false);
                for(const product of warranty.productos)
                    printer.println(`${product.cantidad} x ${product.nombre.trim()}`);
                printer.newLine();
            }

            // Condiciones de garantía
            const conditions = this.normalizeWarrantyText(warranty.condiciones);
            if(conditions){
                for(const line of conditions.split('\n')){
                    if(line){
                        printer.println(line);
                    }else{
                        printer.newLine();
                    }
                }
            }

            // Separar diferentes garantías
            if(index < warranties.length - 1){
                printer.newLine();
                printer.drawLine();
                printer.newLine();
            }

        });

        // Cierre de la sección
        printer.alignCenter();
        printer.drawLine();
        printer.newLine();

        // Restaurar configuración
        printer.setTypeFontA();
        printer.setTextSize(0, 0);
        printer.bold(false);
    }


    private validatePrinterName(name: string): void {
        if (!/^[a-zA-Z0-9_ -]{1,80}$/.test(name)) {
            throw new Error('Nombre de impresora no válido');
        }
    }

    private safeCallback<T extends unknown[]>(callback?: (...args: T) => void,...args: T): void{
        try{
            callback?.(...args);
        }catch(error){
            console.error('Error ejecutando callback:', error);
        }
    }

    private formatWarrantyDuration(duration: GarantiaFactura['duracion'], unit: GarantiaFactura['unidad_duracion']): string|null{
        if(duration === null || unit === null)return null;
        const units = {
            DIAS: { singular: 'día', plural: 'días' },
            MESES: { singular: 'mes', plural: 'meses' },
            ANIOS: { singular: 'año', plural: 'años' }
        } as const;

        const label = duration === 1 ? units[unit].singular : units[unit].plural;
        return `${duration} ${label}`;
    }

    private normalizeWarrantyText(text: string): string{
        return text
            .replace(/\r\n?/g, '\n')
            .replace(/[ \t]+/g, ' ')
            .split('\n')
            .map(line => line.trim())
            .join('\n')
            .replace(/\n{3,}/g, '\n\n')
            .trim();
    }

}